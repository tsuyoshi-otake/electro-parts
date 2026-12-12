import type { InventoryPointV1, PresencePointV1, PricePointV1 } from '../../src/publisher/contract.ts';
import { formatDate, formatDateTime, formatMoney, formatStockCount } from '../core/format.ts';
import { attachReadout, type ReadoutLine, type ReadoutValue } from './chartReadout.ts';

/**
 * Dependency-free SVG step chart of one price segment. A price stays in
 * effect until the next change point; a presence gap (`0`) suspends it, which
 * is drawn as a break in the line. Range prices draw the minimum as the line
 * and the min..max band as a translucent area.
 *
 * Everything is built with DOM APIs (no markup strings) so page content can
 * never be interpreted as HTML.
 */

export interface ChartOptions {
  width: number;
  height: number;
  /** Time range of the observation window; the last step extends to `end`. */
  start: number;
  end: number;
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

/** Presence is effective at the observation itself, including an unlisting at the right edge. */
function listedAt(presence: readonly PresencePointV1[], t: number): boolean {
  let lo = 0, hi = presence.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (presence[mid]![0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return presence[lo - 1]?.[1] === 1;
}

/** Shared axes, but each series stops at its own last observation. No invented tail. */
export function buildComparisonChart(doc: Document, series: readonly ComparisonSeries[], options: Pick<ChartOptions, 'width' | 'height' | 'currency'>): SVGSVGElement {
  const { width, height, currency } = options;
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'group', class: 'eph-chart eph-comparison-chart', 'aria-label': '店舗別の記録価格。各系列はその店舗の最終観測まで。点にフォーカスすると観測日時と価格を確認できます。' });
  if (!series.length) return svg;
  const start = Math.min(...series.map((s) => s.start));
  const end = Math.max(...series.map((s) => s.end));
  const span = Math.max(3_600_000, end - start);
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + plotW * (0.02 + 0.96 * (t - start) / span);
  const prepared = series.map((s) => {
    const intervals = pricedIntervals(s.points, s.presence, s.end).filter((iv) => iv.to > s.start);
    // A relisting on the last day with the same price has neither a price
    // change point nor a positive-length interval. Mark that observation only.
    const last = s.points.at(-1);
    const listing = s.presence.at(-1);
    const points = last && last[0] < s.end && listing?.[0] === s.end && listing[1] === 1
      ? [...s.points, [s.end, last[1], last[2], last[3]] as PricePointV1] : s.points;
    return { ...s, intervals, points };
  });
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of prepared) {
    for (const iv of s.intervals) { lo = Math.min(lo, iv.min); hi = Math.max(hi, iv.max); }
    for (const p of s.points) {
      if (p[0] >= s.start && p[0] <= s.end && p[1] !== 'unavailable' && p[2] !== null && p[3] !== null) { lo = Math.min(lo, p[2]); hi = Math.max(hi, p[3]); }
    }
  }
  if (!Number.isFinite(lo)) {
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = '比較できる価格の記録なし'; svg.appendChild(msg); return svg;
  }
  const margin = Math.max(1, (hi - lo) * 0.15, hi === lo ? hi * 0.1 : 0);
  lo = Math.max(0, lo - margin); hi += margin;
  const y = (v: number) => PAD.top + plotH - (v - lo) / (hi - lo) * plotH;
  for (const v of niceTicks(lo, hi, 4)) {
    const yy = y(v);
    svg.appendChild(el(doc, 'line', { x1: PAD.left, x2: width - PAD.right, y1: yy, y2: yy, class: 'eph-grid' }));
    const label = el(doc, 'text', { x: PAD.left - 6, y: yy + 4, 'text-anchor': 'end', class: 'eph-axis' });
    label.textContent = formatMoney(v, currency); svg.appendChild(label);
  }
  let right = -Infinity;
  let previous = '';
  const shortWindow = end - start < 3 * 86_400_000;
  const labelWidth = shortWindow ? 90 : X_LABEL_WIDTH;
  // Give the endpoints priority; a middle date must not hide the final time.
  const ticks = shortWindow ? [start, end] : [start, start + (end - start) / 2, end];
  for (const t of ticks) {
    const content = shortWindow ? formatDateTime(t).slice(5) : formatDate(t);
    const anchor = t === start ? 'start' : t === end ? 'end' : 'middle';
    const left = x(t) - (anchor === 'end' ? labelWidth : anchor === 'middle' ? labelWidth / 2 : 0);
    if (content === previous || left < right + X_LABEL_GAP) continue;
    const label = el(doc, 'text', { x: x(t), y: height - 6, 'text-anchor': anchor, class: 'eph-axis' });
    label.textContent = content; svg.appendChild(label);
    right = left + labelWidth; previous = content;
  }
  const groups: SVGGElement[] = [];
  prepared.forEach((s, i) => {
    const group = el(doc, 'g', { 'data-series': s.id, 'data-series-index': i, 'aria-label': s.label });
    groups.push(group);
    let line = ''; let band = ''; let lastTo: number | null = null;
    for (const iv of s.intervals) {
      const from = Math.max(iv.from, s.start);
      if (iv.to <= from) continue;
      const x0 = x(from).toFixed(1), x1 = x(iv.to).toFixed(1), yy = y(iv.min).toFixed(1);
      line += lastTo === from ? `V${yy}H${x1}` : `M${x0} ${yy}H${x1}`;
      if (iv.min !== iv.max) band += `M${x0} ${y(iv.max).toFixed(1)}H${x1}V${yy}H${x0}Z`;
      lastTo = iv.to;
    }
    // A change exactly at the final observation has no positive-length
    // interval, but its vertical step still belongs to the history. Do not
    // invent a horizontal tail or bridge an absent interval to that point.
    const endpoint = s.points.find((p) => p[0] === s.end);
    if (lastTo === s.end && listedAt(s.presence, s.end) && endpoint && endpoint[1] !== 'unavailable' && endpoint[2] !== null) line += `V${y(endpoint[2]).toFixed(1)}`;
    if (band) group.appendChild(el(doc, 'path', { d: band, class: 'eph-band' }));
    if (line) group.appendChild(el(doc, 'path', { d: line, class: 'eph-line', fill: 'none' }));
    for (const p of s.points) {
      if (p[0] < s.start || p[0] > s.end || p[1] === 'unavailable' || p[2] === null) continue;
      const value = p[1] === 'range' && p[3] !== null ? `${formatMoney(p[2], currency)}〜${formatMoney(p[3], currency)}` : formatMoney(p[2], currency);
      const label = `${s.label} · ${new Date(p[0]).toISOString()} · ${value}`;
      const dot = el(doc, 'circle', { cx: x(p[0]), cy: y(p[2]), r: 4, class: 'eph-dot', tabindex: 0, role: 'img', 'aria-label': label });
      const title = el(doc, 'title', {}); title.textContent = label; dot.appendChild(title); group.appendChild(dot);
    }
    svg.appendChild(group);
  });
  attachReadout(doc, svg, {
    width, height, left: PAD.left, right: width - PAD.right, top: PAD.top, bottom: height - PAD.bottom, start, end, x,
    time: (px) => start + ((px - PAD.left) / plotW - 0.02) / 0.96 * span,
    timeText: readoutTimeText(start, end),
    lines: prepared.map((s, i) => ({ label: s.label, index: i, group: groups[i]!, valueAt: priceValueAt(s.intervals, s.points, s.presence, s.start, s.end, y, currency) })),
  });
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
export function buildInventoryChart(doc: Document, series: readonly InventorySeries[], options: Pick<ChartOptions, 'width' | 'height'>): SVGSVGElement {
  const { width, height } = options;
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'group', class: 'eph-inventory-chart', 'aria-label': '店舗のページが示す在庫数の推移。点にフォーカスすると観測日時と在庫数を確認できます。' });
  const prepared = series.map((s) => {
    const steps: { from: number; to: number; count: number }[] = [];
    s.points.forEach(([t, count], i) => {
      const to = Math.min(s.end, s.points[i + 1]?.[0] ?? s.end);
      const from = Math.max(t, s.start);
      if (count !== null && to >= from && t <= s.end) steps.push({ from, to, count });
    });
    return { ...s, steps };
  }).filter((s) => s.steps.length > 0);
  if (!prepared.length) {
    // A period that holds no count, such as a month after the last one shown.
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = 'この期間に在庫数の記録なし';
    svg.appendChild(msg);
    return svg;
  }
  const start = Math.min(...prepared.map((s) => s.start));
  const end = Math.max(...prepared.map((s) => s.end));
  const span = Math.max(3_600_000, end - start);
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + plotW * (0.02 + 0.96 * (t - start) / span);
  const hi = Math.max(1, ...prepared.flatMap((s) => s.steps.map((step) => step.count))) * 1.1;
  const y = (v: number) => PAD.top + plotH - v / hi * plotH;
  for (const v of niceTicks(0, hi, 2)) {
    const yy = y(v);
    svg.appendChild(el(doc, 'line', { x1: PAD.left, x2: width - PAD.right, y1: yy, y2: yy, class: 'eph-grid' }));
    const label = el(doc, 'text', { x: PAD.left - 6, y: yy + 4, 'text-anchor': 'end', class: 'eph-axis' });
    label.textContent = String(v);
    svg.appendChild(label);
  }
  let right = -Infinity;
  let previous = '';
  for (const t of [start, end]) {
    const anchor = t === start ? 'start' : 'end';
    const left = anchor === 'end' ? x(t) - X_LABEL_WIDTH : x(t);
    const content = formatDate(t);
    if (content === previous || left < right + X_LABEL_GAP) continue;
    const label = el(doc, 'text', { x: x(t), y: height - 6, 'text-anchor': anchor, class: 'eph-axis' });
    label.textContent = content;
    svg.appendChild(label);
    right = left + X_LABEL_WIDTH;
    previous = content;
  }
  const lines: ReadoutLine[] = [];
  for (const s of prepared) {
    const group = el(doc, 'g', { 'data-series': s.id, 'data-series-index': s.index, 'aria-label': `${s.label}の在庫数` });
    lines.push({ label: s.label, index: s.index, group, valueAt: stockValueAt(s, y) });
    let line = '';
    let lastTo: number | null = null;
    for (const step of s.steps) {
      const yy = y(step.count).toFixed(1);
      line += lastTo === step.from ? `V${yy}H${x(step.to).toFixed(1)}` : `M${x(step.from).toFixed(1)} ${yy}H${x(step.to).toFixed(1)}`;
      lastTo = step.to;
    }
    group.appendChild(el(doc, 'path', { d: line, class: 'eph-line', fill: 'none' }));
    for (const [t, count] of s.points) {
      if (count === null || t < s.start || t > s.end) continue;
      const label = `${s.label} · ${formatDateTime(t)} · 在庫数 ${formatStockCount(count, s.cappedAt)}`;
      const dot = el(doc, 'circle', { cx: x(t), cy: y(count), r: 3, class: 'eph-dot', tabindex: 0, role: 'img', 'aria-label': label });
      const title = el(doc, 'title', {});
      title.textContent = label;
      dot.appendChild(title);
      group.appendChild(dot);
    }
    svg.appendChild(group);
  }
  attachReadout(doc, svg, {
    width, height, left: PAD.left, right: width - PAD.right, top: PAD.top, bottom: height - PAD.bottom, start, end, x,
    time: (px) => start + ((px - PAD.left) / plotW - 0.02) / 0.96 * span,
    timeText: readoutTimeText(start, end),
    lines,
  });
  return svg;
}

/** Date only, or date and time for a window shorter than three days (as the x axis). */
function readoutTimeText(start: number, end: number): (t: number) => string {
  return end - start < 3 * 86_400_000 ? formatDateTime : formatDate;
}

/** The step in effect at `t`: the later one where two meet. */
function stepAt<T extends { from: number; to: number }>(steps: readonly T[], t: number): T | undefined {
  let found: T | undefined;
  for (const step of steps) {
    if (step.from > t) break;
    if (t <= step.to) found = step;
  }
  return found;
}

/** The point closest to `t` within `tolerance`. */
function nearestPoint<T extends readonly [number, ...unknown[]]>(points: readonly T[], t: number, tolerance: number): T | undefined {
  let best: T | undefined;
  for (const p of points) if (Math.abs(p[0] - t) <= tolerance && (best === undefined || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
  return best;
}

function priceText(min: number, max: number, currency: string): string {
  return min === max ? formatMoney(min, currency) : `${formatMoney(min, currency)}〜${formatMoney(max, currency)}`;
}

/**
 * The price a line shows at `t`: a dot under the pointer reads as that dot,
 * otherwise the step in effect. The dots are filtered as the drawn ones are.
 */
function priceValueAt(intervals: readonly Interval[], points: readonly PricePointV1[], presence: readonly PresencePointV1[], from: number, to: number, y: (v: number) => number, currency: string): ReadoutLine['valueAt'] {
  const dots = points.filter((p) => p[0] >= from && p[0] <= to && p[1] !== 'unavailable' && p[2] !== null);
  return (t, tolerance) => {
    if (t < from - tolerance || t > to + tolerance) return { text: '観測期間外' };
    if (!listedAt(presence, Math.min(to, Math.max(from, t)))) return { text: '価格の記録なし' };
    const dot = nearestPoint(dots, t, tolerance);
    if (dot !== undefined && dot[2] !== null) return { text: priceText(dot[2], dot[1] === 'range' && dot[3] !== null ? dot[3] : dot[2], currency), y: y(dot[2]) };
    const step = stepAt(intervals, t);
    return step === undefined ? { text: '価格の記録なし' } : { text: priceText(step.min, step.max, currency), y: y(step.min) };
  };
}

function stockValueAt(s: InventorySeries & { steps: readonly { from: number; to: number; count: number }[] }, y: (v: number) => number): ReadoutLine['valueAt'] {
  const dots = s.points.filter(([t, count]) => count !== null && t >= s.start && t <= s.end);
  const text = (count: number) => `在庫数 ${formatStockCount(count, s.cappedAt)}`;
  return (t, tolerance): ReadoutValue => {
    if (t < s.start - tolerance || t > s.end + tolerance) return { text: '観測期間外' };
    const dot = nearestPoint(dots, t, tolerance);
    if (dot !== undefined && dot[1] !== null) return { text: text(dot[1]), y: y(dot[1]) };
    const step = stepAt(s.steps, t);
    return step === undefined ? { text: '在庫数の記録なし' } : { text: text(step.count), y: y(step.count) };
  };
}

function el<K extends keyof SVGElementTagNameMap>(doc: Document, name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function niceTicks(lo: number, hi: number, count: number): number[] {
  if (hi <= lo) return [lo];
  const rough = (hi - lo) / count;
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
  const { width, height, start, end, currency } = options;
  // The price in effect at the last observation is drawn up to a short tail
  // past `end`, otherwise a change at the final observation would be
  // invisible. The tail is a drawing artifact, so it must stay a small
  // fraction of the width: a one-day floor consumed half the plot of a
  // two-observation window and dragged the end label into the start label.
  const tail = Math.max(3_600_000, (end - start) * 0.04);
  const drawEnd = end + tail;
  // A window that starts after the first change keeps the price in effect at
  // its start, drawn from the start; what came before is outside the plot.
  const intervals = pricedIntervals(points, presence, drawEnd).filter((iv) => iv.to > start).map((iv) => (iv.from < start ? { ...iv, from: start } : iv));
  const changesInWindow = points.filter((p) => p[0] >= start && p[0] <= end).length;
  const svg = el(doc, 'svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', class: 'eph-chart' });
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const span = Math.max(1, drawEnd - start);
  const x = (t: number) => PAD.left + ((t - start) / span) * plotW;

  if (intervals.length === 0) {
    const title = el(doc, 'title', {});
    title.textContent = '観測期間内に価格の記録はありません';
    svg.appendChild(title);
    svg.setAttribute('aria-label', title.textContent);
    const msg = el(doc, 'text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'eph-chart-empty' });
    msg.textContent = '価格の記録なし';
    svg.appendChild(msg);
    return svg;
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const iv of intervals) {
    lo = Math.min(lo, iv.min);
    hi = Math.max(hi, iv.max);
  }
  if (lo === hi) {
    lo = Math.max(0, lo * 0.9);
    hi = hi * 1.1 || 1;
  } else {
    const margin = (hi - lo) * 0.15;
    lo = Math.max(0, lo - margin);
    hi += margin;
  }
  const y = (v: number) => PAD.top + plotH - ((v - lo) / (hi - lo)) * plotH;

  const summary = `${formatDate(start)}〜${formatDate(end)} の価格推移。最低 ${formatMoney(Math.min(...intervals.map((i) => i.min)), currency)}、最高 ${formatMoney(Math.max(...intervals.map((i) => i.max)), currency)}、変更点 ${changesInWindow} 件。${options.label ?? ''}`.trim();
  // The summary is the accessible name only: a <title> on the root would pop
  // the browser's own tooltip over the pointer readout.
  svg.setAttribute('aria-label', summary);

  // Grid + y labels.
  for (const v of niceTicks(lo, hi, 4)) {
    const yy = y(v);
    svg.appendChild(el(doc, 'line', { x1: PAD.left, x2: width - PAD.right, y1: yy, y2: yy, class: 'eph-grid' }));
    const label = el(doc, 'text', { x: PAD.left - 6, y: yy + 4, 'text-anchor': 'end', class: 'eph-axis' });
    label.textContent = formatMoney(v, currency);
    svg.appendChild(label);
  }
  // x labels: first, middle, last -- but only those that stay readable. A
  // window a day or two wide puts all three within a few dozen units of each
  // other and repeats the same date, which rendered as one smear of glyphs.
  // The last change point sits well left of the right edge in that case, so
  // the labels have to be measured where they actually land, not spaced by
  // their anchor positions.
  let lastRight = -Infinity;
  let lastText = '';
  for (const t of [start, start + (end - start) / 2, end]) {
    const text = formatDate(t);
    const anchor = t === start ? 'start' : t === end ? 'end' : 'middle';
    const at = x(t);
    const left = anchor === 'start' ? at : anchor === 'end' ? at - X_LABEL_WIDTH : at - X_LABEL_WIDTH / 2;
    if (text === lastText || left < lastRight + X_LABEL_GAP) continue;
    const label = el(doc, 'text', { x: at, y: height - 6, 'text-anchor': anchor, class: 'eph-axis' });
    label.textContent = text;
    svg.appendChild(label);
    lastRight = left + X_LABEL_WIDTH;
    lastText = text;
  }

  // Range band (min..max) and step line (min).
  let band = '';
  let line = '';
  let prevTo: number | null = null;
  for (const iv of intervals) {
    const x0 = x(iv.from).toFixed(1);
    const x1 = x(iv.to).toFixed(1);
    const yMin = y(iv.min).toFixed(1);
    const yMax = y(iv.max).toFixed(1);
    if (iv.min !== iv.max) band += `M${x0} ${yMax}H${x1}V${yMin}H${x0}Z`;
    line += prevTo === iv.from ? `V${yMin}H${x1}` : `M${x0} ${yMin}H${x1}`;
    prevTo = iv.to;
  }
  if (band !== '') svg.appendChild(el(doc, 'path', { d: band, class: 'eph-band' }));
  svg.appendChild(el(doc, 'path', { d: line, class: 'eph-line', fill: 'none' }));

  // Mark the boundary vertically so no price line crosses an unlisted period.
  for (let i = 1; i < intervals.length; i++) {
    const a = intervals[i - 1] as Interval;
    const b = intervals[i] as Interval;
    if (a.to < b.from) {
      svg.appendChild(el(doc, 'line', { x1: x(a.to), x2: x(a.to), y1: PAD.top, y2: height - PAD.bottom, class: 'eph-gap' }));
    }
  }
  // Change-point markers.
  for (const p of points) {
    if (p[1] === 'unavailable' || p[2] === null || p[0] < start || p[0] > end) continue;
    const dot = el(doc, 'circle', { cx: x(p[0]), cy: y(p[2]), r: 3, class: 'eph-dot' });
    const t = el(doc, 'title', {});
    t.textContent = `${formatDate(p[0])}: ${p[1] === 'range' && p[3] !== null && p[3] !== p[2] ? `${formatMoney(p[2], currency)}〜${formatMoney(p[3], currency)}` : formatMoney(p[2], currency)}`;
    dot.appendChild(t);
    svg.appendChild(dot);
  }
  // The readout stops at the last observation; the tail after it is drawing only.
  attachReadout(doc, svg, {
    width, height, left: PAD.left, right: width - PAD.right, top: PAD.top, bottom: height - PAD.bottom, start, end, x,
    time: (px) => start + (px - PAD.left) / plotW * span,
    timeText: readoutTimeText(start, end),
    lines: [{ label: '', index: 0, valueAt: priceValueAt(intervals, points, presence, start, end, y, currency) }],
  });
  return svg;
}
