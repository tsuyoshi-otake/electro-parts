import type { InventoryPointV1, PresencePointV1, PricePointV1 } from '../../src/publisher/contract.ts';
import { formatDate, formatDateTime, formatMoney, formatStockCount } from '../core/format.ts';
import { attachReadout, type ReadoutLine } from './chartReadout.ts';

/**
 * Dependency-free SVG step chart of one price segment. A price stays in
 * effect until the next change point; a presence gap (`0`) suspends it, which
 * is drawn as a break in the line. Range prices draw the minimum as the line
 * and the min..max band as a translucent area.
 *
 * Everything is built with DOM APIs (no markup strings) so page content can
 * never be interpreted as HTML.
 */

interface TimeWindow {
  start: number;
  end: number;
}

export interface ChartOptions extends TimeWindow {
  width: number;
  height: number;
  /** Timeline shared by price and stock. Each series keeps its own observation limits. */
  window?: TimeWindow;
  currency: string;
  /** Extra summary appended to the accessible label. */
  label?: string;
}

interface Interval {
  from: number;
  to: number;
  min: number;
  max: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** `left` holds the y tick labels: 56 suited the 11px axis font, and 56 x 12/11 rounds up to 62 for 12px. */
const PAD = { left: 62, right: 12, top: 10, bottom: 24 };

/** Use the same scale in both panels, even when only some stores report stock. */
function timeAxis(options: Pick<ChartOptions, 'width' | 'height' | 'window'>, series: readonly TimeWindow[]) {
  const { width, height } = options;
  const start = options.window?.start ?? Math.min(...series.map(s => s.start));
  const end = options.window?.end ?? Math.max(...series.map(s => s.end));
  const span = end - start;
  const plot = width - PAD.left - PAD.right;
  const left = PAD.left + plot * 0.02;
  const length = plot * 0.96;
  return {
    width, height, left: PAD.left, right: width - PAD.right, top: PAD.top, bottom: height - PAD.bottom, start, end,
    x: (t: number) => left + length * (span > 0 ? (t - start) / span : 0.5),
    time: (px: number) => Math.round(start + (px - left) / length * span),
    timeText: span < 3 * 86_400_000 ? formatDateTime : formatDate,
  };
}

type TimeAxis = ReturnType<typeof timeAxis>;

function axisLabels(doc: Document, svg: SVGSVGElement, axis: TimeAxis): void {
  const { start, end, x, height } = axis;
  const short = end > start && end - start < 3 * 86_400_000;
  const labelWidth = short ? 90 : X_LABEL_WIDTH;
  const dates = [start, end];
  // Reserve space for the last date before considering a middle label.
  if (!short && x(end) - x(start) >= 3 * labelWidth + 2 * X_LABEL_GAP) dates.splice(1, 0, (start + end) / 2);
  let right = -Infinity;
  let previous = '';
  for (const t of dates) {
    const content = short ? formatDateTime(t).slice(5) : formatDate(t);
    const anchor = start === end ? 'middle' : t === start ? 'start' : t === end ? 'end' : 'middle';
    const left = x(t) - (anchor === 'end' ? labelWidth : anchor === 'middle' ? labelWidth / 2 : 0);
    if (content === previous || left < right + X_LABEL_GAP) continue;
    const label = el(doc, 'text', { x: x(t), y: height - 6, 'text-anchor': anchor, class: 'eph-axis' });
    label.textContent = content;
    svg.appendChild(label);
    right = left + labelWidth;
    previous = content;
  }
}

/** Splits the price change points into priced, listed intervals. Exported for tests. */
export function pricedIntervals(points: readonly PricePointV1[], presence: readonly PresencePointV1[], end: number): Interval[] {
  const out: Interval[] = [];
  const cuts = new Set<number>([end]);
  for (const [t] of points) cuts.add(t);
  for (const [t] of presence) cuts.add(t);
  const times = [...cuts].sort((a, b) => a - b);
  let price: PricePointV1 | null = null;
  let pi = 0;
  let presenceIndex = 0;
  let present = false;
  for (let i = 0; i < times.length - 1; i++) {
    const from = times[i] as number;
    const to = times[i + 1] as number;
    while (pi < points.length && (points[pi] as PricePointV1)[0] <= from) {
      price = points[pi] as PricePointV1;
      pi += 1;
    }
    if (price === null || price[1] === 'unavailable' || price[2] === null || price[3] === null) continue;
    while (presenceIndex < presence.length && presence[presenceIndex]![0] <= from) {
      present = presence[presenceIndex]![1] === 1;
      presenceIndex += 1;
    }
    if (!present) continue;
    if (to > end) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.to === from && last.min === price[2] && last.max === price[3]) last.to = to;
    else out.push({ from, to, min: price[2], max: price[3] });
  }
  return out;
}

export interface ComparisonSeries {
  id: string;
  label: string;
  points: readonly PricePointV1[];
  presence: readonly PresencePointV1[];
  start: number;
  end: number;
}

/** Latest recorded state at or before the requested time, including exact changes. */
function pointAt<T extends readonly [number, ...unknown[]]>(points: readonly T[], t: number): T | undefined {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid]![0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return points[lo - 1];
}

type PricedPoint = [number, 'exact' | 'range', number, number];

function priced(point: PricePointV1 | undefined): point is PricedPoint {
  return point !== undefined && point[1] !== 'unavailable' && point[2] !== null && point[3] !== null;
}

function preparePrices(series: Omit<ComparisonSeries, 'id' | 'label'>, window: TimeWindow) {
  const { presence, points } = series;
  const start = Math.max(series.start, window.start);
  const end = Math.min(series.end, window.end);
  const intervals = pricedIntervals(points, presence, end)
    .filter(iv => iv.to > start)
    .map(iv => iv.from < start ? { ...iv, from: start } : iv);
  const dots = points.filter((p): p is PricedPoint =>
    p[0] >= start && p[0] <= end && priced(p) && pointAt(presence, p[0])?.[1] === 1);
  // A final relisting at an unchanged price has no change point or interval.
  // Show the observation itself, without extending it beyond the series end.
  const listing = pointAt(presence, end);
  if (start <= end && (listing?.[0] === end || start === end) && listing?.[1] === 1 && dots.at(-1)?.[0] !== end) {
    const last = pointAt(points, end);
    if (priced(last)) dots.push([end, last[1], last[2], last[3]]);
  }
  return { start, end, presence, points, intervals, dots };
}

type PreparedPrices = ReturnType<typeof preparePrices>;

function priceRange(series: readonly PreparedPrices[]) {
  let min = Infinity, max = -Infinity;
  for (const s of series) {
    for (const iv of s.intervals) { min = Math.min(min, iv.min); max = Math.max(max, iv.max); }
    for (const p of s.dots) { min = Math.min(min, p[2]); max = Math.max(max, p[3]); }
  }
  return { min, max };
}

function priceScale(doc: Document, svg: SVGSVGElement, axis: TimeAxis, currency: string, min: number, max: number) {
  const margin = Math.max(1, (max - min) * 0.15, max === min ? max * 0.1 : 0);
  const lo = Math.max(0, min - margin), hi = max + margin;
  const y = (v: number) => axis.bottom - (v - lo) / (hi - lo) * (axis.bottom - axis.top);
  for (const v of niceTicks(lo, hi, 4)) {
    const yy = y(v);
    svg.appendChild(el(doc, 'line', { x1: axis.left, x2: axis.right, y1: yy, y2: yy, class: 'eph-grid' }));
    const label = el(doc, 'text', { x: axis.left - 6, y: yy + 4, 'text-anchor': 'end', class: 'eph-axis' });
    label.textContent = formatMoney(v, currency);
    svg.appendChild(label);
  }
  axisLabels(doc, svg, axis);
  return y;
}

function drawDot(doc: Document, parent: SVGElement, t: number, cx: number, cy: number, r: number, label: string): void {
  const dot = el(doc, 'circle', { cx, cy, r, class: 'eph-dot', 'data-observed-at': t, role: 'img', 'aria-label': label });
  const title = el(doc, 'title', {});
  title.textContent = label;
  dot.appendChild(title);
  parent.appendChild(dot);
}

function drawPrices(doc: Document, parent: SVGElement, axis: TimeAxis, s: PreparedPrices, y: (v: number) => number, currency: string, store?: string): void {
  let line = '', band = '';
  let lastTo: number | null = null;
  for (const iv of s.intervals) {
    const x0 = axis.x(iv.from).toFixed(1), x1 = axis.x(iv.to).toFixed(1), yy = y(iv.min).toFixed(1);
    if (!store && lastTo !== null && lastTo < iv.from) {
      parent.appendChild(el(doc, 'line', { x1: axis.x(lastTo), x2: axis.x(lastTo), y1: axis.top, y2: axis.bottom, class: 'eph-gap' }));
    }
    line += lastTo === iv.from ? `V${yy}H${x1}` : `M${x0} ${yy}H${x1}`;
    if (iv.min !== iv.max) band += `M${x0} ${y(iv.max).toFixed(1)}H${x1}V${yy}H${x0}Z`;
    lastTo = iv.to;
  }
  const endpoint = s.dots.at(-1);
  if (lastTo === s.end && endpoint?.[0] === s.end) line += `V${y(endpoint[2]).toFixed(1)}`;
  if (band) parent.appendChild(el(doc, 'path', { d: band, class: 'eph-band' }));
  if (line) parent.appendChild(el(doc, 'path', { d: line, class: 'eph-line', fill: 'none' }));
  for (const [t, , min, max] of s.dots) {
    const label = `${store ? store + ' · ' : ''}${formatDateTime(t)} · ${priceText(min, max, currency)}`;
    drawDot(doc, parent, t, axis.x(t), y(min), store ? 4 : 3, label);
  }
}

/** Shared axes, but each series stops at its own last observation. */
export function buildComparisonChart(doc: Document, series: readonly ComparisonSeries[], options: Pick<ChartOptions, 'width' | 'height' | 'currency' | 'window'>): SVGSVGElement {
  const { width, height, currency } = options;
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'group', class: 'eph-chart eph-comparison-chart', 'aria-label': '店舗別の記録価格。各系列はその店舗の最終観測まで。' });
  if (!series.length) return svg;
  const axis = timeAxis(options, series);
  const prepared = series.map(s => ({ id: s.id, label: s.label, ...preparePrices(s, axis) }));
  const { min, max } = priceRange(prepared);
  if (!Number.isFinite(min)) {
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = '比較できる価格の記録なし';
    svg.appendChild(msg);
    return svg;
  }
  const y = priceScale(doc, svg, axis, currency, min, max);
  const lines = prepared.map((s, index) => {
    const group = el(doc, 'g', { 'data-series': s.id, 'data-series-index': index, 'aria-label': s.label });
    drawPrices(doc, group, axis, s, y, currency, s.label);
    svg.appendChild(group);
    return { label: s.label, index, group, valueAt: priceValueAt(s, y, currency) };
  });
  attachReadout(doc, svg, { ...axis, lines });
  return svg;
}

export interface InventorySeries {
  /** The price series id, so the store switches hide both lines together. */
  id: string;
  label: string;
  /** Color slot shared with the price chart. */
  index: number;
  points: readonly InventoryPointV1[];
  start: number;
  end: number;
  /** The store's display cap; a count at it is a lower bound and reads 「N+」. */
  cappedAt?: number;
}

/**
 * Recorded stock counts as steps under the price chart. A count holds until
 * the next point; a null count (none shown at that observation) breaks the
 * line, and each series stops at its own last observation.
 */
export function buildInventoryChart(doc: Document, series: readonly InventorySeries[], options: Pick<ChartOptions, 'width' | 'height' | 'window'>): SVGSVGElement {
  const { width, height } = options;
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'group', class: 'eph-inventory-chart', 'aria-label': '店舗のページが示す在庫数の推移。' });
  const axis = timeAxis(options, series);
  const prepared = series.map((s) => {
    const start = Math.max(s.start, axis.start);
    const end = Math.min(s.end, axis.end);
    const steps: { from: number; to: number; count: number }[] = [];
    s.points.forEach(([t, count], i) => {
      const next = s.points[i + 1]?.[0] ?? Infinity;
      const to = Math.min(end, next);
      const from = Math.max(t, start);
      if (count !== null && to >= from && next > start) steps.push({ from, to, count });
    });
    return { ...s, start, end, steps };
  }).filter((s) => s.steps.length > 0);
  if (!prepared.length) {
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = 'この期間に在庫数の記録なし';
    svg.appendChild(msg);
    return svg;
  }
  let highest = 1;
  for (const s of prepared) for (const step of s.steps) highest = Math.max(highest, step.count);
  const hi = highest * 1.1;
  const y = (v: number) => axis.bottom - v / hi * (axis.bottom - axis.top);
  for (const v of niceTicks(0, hi, 2)) {
    const yy = y(v);
    svg.appendChild(el(doc, 'line', { x1: axis.left, x2: axis.right, y1: yy, y2: yy, class: 'eph-grid' }));
    const label = el(doc, 'text', { x: axis.left - 6, y: yy + 4, 'text-anchor': 'end', class: 'eph-axis' });
    label.textContent = String(v);
    svg.appendChild(label);
  }
  axisLabels(doc, svg, axis);
  const lines: ReadoutLine[] = [];
  for (const s of prepared) {
    const group = el(doc, 'g', { 'data-series': s.id, 'data-series-index': s.index, 'aria-label': `${s.label}の在庫数` });
    lines.push({ label: s.label, index: s.index, group, valueAt: stockValueAt(s, y) });
    let line = '';
    let lastTo: number | null = null;
    for (const step of s.steps) {
      const yy = y(step.count).toFixed(1);
      const to = `H${axis.x(step.to).toFixed(1)}`;
      if (lastTo === step.from) line += `V${yy}${to}`;
      else if (step.to > step.from) line += `M${axis.x(step.from).toFixed(1)} ${yy}${to}`;
      lastTo = step.to;
    }
    if (line) group.appendChild(el(doc, 'path', { d: line, class: 'eph-line', fill: 'none' }));
    for (const [t, count] of s.points) {
      if (count === null || t < s.start || t > s.end) continue;
      const label = `${s.label} · ${formatDateTime(t)} · 在庫数 ${formatStockCount(count, s.cappedAt)}`;
      drawDot(doc, group, t, axis.x(t), y(count), 3, label);
    }
    svg.appendChild(group);
  }
  attachReadout(doc, svg, { ...axis, lines });
  return svg;
}

function priceText(min: number, max: number, currency: string): string {
  return min === max ? formatMoney(min, currency) : `${formatMoney(min, currency)}〜${formatMoney(max, currency)}`;
}

/** The readout owns the guide time. A line must never independently snap to a later observation. */
function priceValueAt(s: PreparedPrices, y: (v: number) => number, currency: string): ReadoutLine['valueAt'] {
  return (t) => {
    if (t < s.start || t > s.end) return { text: '観測期間外' };
    const price = pointAt(s.points, t);
    if (!priced(price) || pointAt(s.presence, t)?.[1] !== 1) return { text: '価格の記録なし' };
    return { text: priceText(price[2], price[3], currency), y: y(price[2]) };
  };
}

function stockValueAt(s: InventorySeries, y: (v: number) => number): ReadoutLine['valueAt'] {
  return (t) => {
    if (t < s.start || t > s.end) return { text: '観測期間外' };
    const count = pointAt(s.points, t)?.[1];
    if (count === null || count === undefined) return { text: '在庫数の記録なし' };
    return { text: `在庫数 ${formatStockCount(count, s.cappedAt)}`, y: y(count) };
  };
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function niceTicks(lo: number, hi: number, count: number): number[] {
  if (hi <= lo) return [lo];
  // Quantities and minor currency units are integers. Fractional ticks can
  // otherwise round to repeated labels at the same vertical position.
  const rough = Math.max(1, (hi - lo) / count);
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= rough) ?? mag * 10;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(Math.round(v));
  return ticks;
}

/** A `YYYY-MM-DD` at the 12px axis font, in viewBox units: 56 measured at 11px scales to 61, plus the 2 units of slack it had before. */
const X_LABEL_WIDTH = 63;
/** Clear space required between two x-axis dates, in the same units. */
const X_LABEL_GAP = 12;

export function buildStepChart(doc: Document, points: readonly PricePointV1[], presence: readonly PresencePointV1[], options: ChartOptions): SVGSVGElement {
  const { width, height, currency } = options;
  const axis = timeAxis(options, [options]);
  const s = preparePrices({ points, presence, start: options.start, end: options.end }, axis);
  const { min, max } = priceRange([s]);
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', class: 'eph-chart' });
  if (!Number.isFinite(min)) {
    svg.setAttribute('aria-label', '観測期間内に価格の記録はありません');
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = '価格の記録なし';
    svg.appendChild(msg);
    return svg;
  }
  const changes = points.filter(p => p[0] >= s.start && p[0] <= s.end).length;
  const summary = `${formatDate(axis.start)}〜${formatDate(axis.end)} の価格推移。最低 ${formatMoney(min, currency)}、最高 ${formatMoney(max, currency)}、変更点 ${changes} 件。${options.label ?? ''}`.trim();
  svg.setAttribute('aria-label', summary);
  const y = priceScale(doc, svg, axis, currency, min, max);
  drawPrices(doc, svg, axis, s, y, currency);
  attachReadout(doc, svg, { ...axis, lines: [{ label: '', index: 0, valueAt: priceValueAt(s, y, currency) }] });
  return svg;
}
