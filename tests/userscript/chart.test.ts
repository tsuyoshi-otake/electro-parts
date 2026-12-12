import { describe, expect, it } from 'vitest';
import type { PresencePointV1, PricePointV1 } from '../../src/publisher/contract.ts';
import { buildComparisonChart, buildInventoryChart, buildStepChart, pricedIntervals, type InventorySeries } from '../../userscript/ui/chart.ts';
import { formatDateTime, formatMoney, formatPercent, formatPriceValue, formatSignedMoney, formatStockCount } from '../../userscript/core/format.ts';

const D = 86_400_000;
const t = (day: number) => 1_800_000_000_000 + day * D;

describe('step chart intervals', () => {
  it('extends each price to the next change point and to the window end', () => {
    const points: PricePointV1[] = [
      [t(0), 'exact', 100, 100],
      [t(5), 'exact', 120, 120],
    ];
    const presence: PresencePointV1[] = [[t(0), 1]];
    expect(pricedIntervals(points, presence, t(9))).toEqual([
      { from: t(0), to: t(5), min: 100, max: 100 },
      { from: t(5), to: t(9), min: 120, max: 120 },
    ]);
  });

  it('breaks the line while the product is unlisted and skips unavailable prices', () => {
    const points: PricePointV1[] = [
      [t(0), 'exact', 100, 100],
      [t(4), 'unavailable', null, null],
      [t(6), 'range', 90, 110],
    ];
    const presence: PresencePointV1[] = [
      [t(0), 1],
      [t(2), 0],
      [t(3), 1],
    ];
    expect(pricedIntervals(points, presence, t(8))).toEqual([
      { from: t(0), to: t(2), min: 100, max: 100 },
      { from: t(3), to: t(4), min: 100, max: 100 },
      { from: t(6), to: t(8), min: 90, max: 110 },
    ]);
  });

  it('renders an accessible SVG with a band for range prices and a gap marker', () => {
    const points: PricePointV1[] = [
      [t(0), 'exact', 100, 100],
      [t(6), 'range', 90, 110],
    ];
    const presence: PresencePointV1[] = [
      [t(0), 1],
      [t(2), 0],
      [t(3), 1],
    ];
    const svg = buildStepChart(document, points, presence, { width: 640, height: 200, start: t(0), end: t(8), currency: 'JPY' });
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toContain('最低 ￥90');
    expect(svg.getAttribute('aria-label')).toContain('最高 ￥110');
    expect(svg.querySelector('path.eph-band')).not.toBeNull();
    expect(svg.querySelector('line.eph-gap')).not.toBeNull();
    expect(svg.querySelectorAll('circle')).toHaveLength(2);
    const line = svg.querySelector('path.eph-line')!.getAttribute('d')!;
    expect(line.split('M')).toHaveLength(3); // two separate runs → two moveTo commands
    expect(svg.getAttribute('aria-label')).toContain('変更点 2 件');
  });

  it('prints one date per x label, and drops the ones that would collide', () => {
    const axis = (start: number, end: number) =>
      [...buildStepChart(document, [[start, 'exact', 100, 100]], [[start, 1]], { width: 640, height: 200, start, end, currency: 'JPY' })
        .querySelectorAll('text.eph-axis')]
        .map((n) => n.textContent)
        .filter((v) => v !== null && /^\d{2,4}-/.test(v));
    // A wide window has room for first / middle / last.
    expect(axis(t(0), t(90))).toHaveLength(3);
    // Short windows carry the time on both charts.
    expect(axis(t(0), t(1))).toEqual([formatDateTime(t(0)).slice(5), formatDateTime(t(1)).slice(5)]);
    // A single observation has one date to state, not three.
    expect(axis(t(0), t(0))).toEqual(['2027-01-15']);
  });

  it('renders an explicit empty state when nothing priced was listed', () => {
    const svg = buildStepChart(document, [[t(0), 'unavailable', null, null]], [[t(0), 1]], { width: 640, height: 200, start: t(0), end: t(8), currency: 'JPY' });
    expect(svg.textContent).toContain('価格の記録なし');
    expect(svg.querySelector('path')).toBeNull();
  });
});

describe('formatting', () => {
  it('formats money in minor units per currency, with signs and percentages', () => {
    expect(formatMoney(1200, 'JPY')).toBe('￥1,200');
    expect(formatMoney(1234, 'USD')).toBe('$12.34');
    expect(formatSignedMoney(-50, 'JPY')).toBe('−￥50');
    expect(formatSignedMoney(0, 'JPY')).toBe('±￥0');
    expect(formatPercent(4.35)).toBe('+4.4%');
    expect(formatPercent(-10)).toBe('−10.0%');
    expect(formatPriceValue({ state: 'range', minAmountMinor: 90, maxAmountMinor: 110 }, 'JPY')).toBe('￥90〜￥110');
    expect(formatPriceValue({ state: 'unavailable', minAmountMinor: null, maxAmountMinor: null }, 'JPY')).toBe('価格表示なし');
  });
  it('reads a stock count at the display cap as a lower bound (#74)', () => {
    expect(formatStockCount(42)).toBe('42');
    expect(formatStockCount(99, 100)).toBe('99');
    expect(formatStockCount(100, 100)).toBe('100+');
    expect(formatStockCount(0, 100)).toBe('0');
  });
});

describe('stock count chart', () => {
  const series = (points: [number, number | null][], extra: Partial<InventorySeries> = {}): InventorySeries =>
    ({ id: 'current', label: 'Store A', index: 0, points, start: t(0), end: t(9), ...extra });
  const paths = (svg: SVGSVGElement) => [...svg.querySelectorAll('g[data-series] path')].map((p) => p.getAttribute('d')!);

  it('holds each count until the next point and breaks the line where no count was shown', () => {
    const svg = buildInventoryChart(document, [series([[t(0), 20], [t(3), null], [t(5), 781]])], { width: 640, height: 120 });
    // Two runs: 20 from day 0 to 3, then 781 from day 5 to the last observation.
    expect(paths(svg)[0]!.match(/M/g)).toHaveLength(2);
    expect([...svg.querySelectorAll('circle')].map((c) => c.getAttribute('aria-label'))).toEqual([
      expect.stringContaining('在庫数 20'), expect.stringContaining('在庫数 781'),
    ]);
    expect(svg.getAttribute('aria-label')).toContain('在庫数の推移');
    expect([...svg.querySelectorAll('text.eph-axis')].map((n) => n.textContent)).toContain('0');
  });

  it('shows a single tick per unit when only one item remains', () => {
    const svg = buildInventoryChart(document, [series([[t(0), 1]])], { width: 286, height: 110 });
    expect([...svg.querySelectorAll('text.eph-axis')].map(n => n.textContent).filter(t => /^\d+$/.test(t!))).toEqual(['0', '1']);
  });

  it('stops each series at its own last observation and keeps its color slot', () => {
    const svg = buildInventoryChart(document, [
      series([[t(0), 5]]),
      series([[t(0), 8], [t(7), 9]], { id: 'other', label: 'Store B', index: 2, end: t(7) }),
    ], { width: 640, height: 120 });
    const groups = [...svg.querySelectorAll<SVGGElement>('g[data-series]')];
    expect(groups.map((g) => [g.dataset['series'], g.getAttribute('data-series-index')])).toEqual([['current', '0'], ['other', '2']]);
    const ends = paths(svg).map((d) => Number(d.split('H').at(-1)));
    expect(ends[1]).toBeLessThan(ends[0]!);
  });

  it('draws nothing for series without any count', () => {
    const svg = buildInventoryChart(document, [series([[t(0), null]]), series([], { id: 'other' })], { width: 640, height: 120 });
    expect(svg.querySelectorAll('g[data-series]')).toHaveLength(0);
  });

  it('says so when the chosen period holds no count, instead of leaving the box blank', () => {
    // The last count was shown and then went missing on day 3; the window starts on day 5.
    const svg = buildInventoryChart(document, [series([[t(0), 20], [t(3), null]], { start: t(5) })], { width: 640, height: 120 });
    expect(svg.querySelectorAll('g[data-series]')).toHaveLength(0);
    expect(svg.querySelector('text.eph-chart-empty')?.textContent).toBe('この期間に在庫数の記録なし');
  });

  it('draws the count in effect at the start of the window from the start, and no dot for a point before it', () => {
    const svg = buildInventoryChart(document, [series([[t(0), 20], [t(6), 12]], { start: t(3) })], { width: 640, height: 120 });
    expect([...svg.querySelectorAll('circle')].map((c) => c.getAttribute('aria-label'))).toEqual([expect.stringContaining('在庫数 12')]);
    // 20 from the window start to day 6, then 12 to the end: two steps.
    const d = paths(svg)[0]!;
    expect(d.startsWith('M')).toBe(true);
    expect(d.match(/H/g)).toHaveLength(2);
  });
});

describe('step chart over a window that starts after the first change', () => {
  const points: PricePointV1[] = [[t(0), 'exact', 100, 100], [t(5), 'exact', 120, 120], [t(9), 'exact', 140, 140]];
  const presence: PresencePointV1[] = [[t(0), 1]];
  const xs = (d: string) => [...d.matchAll(/[MH]\s*(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));

  it('draws the price in effect at the start from the start of the plot, and nothing left of it', () => {
    const svg = buildStepChart(document, points, presence, { width: 640, height: 200, start: t(6), end: t(10), currency: 'JPY' });
    const d = svg.querySelector('path.eph-line')!.getAttribute('d')!;
    // At 640 px the shared inset for the first marker is 2% of the 566 px plot.
    expect(d.startsWith('M73.3 ')).toBe(true);
    expect(Math.min(...xs(d))).toBeGreaterThanOrEqual(62);
    // 120 from day 6 (the start) to day 9, then 140: two steps, so one vertical join.
    expect(d.match(/V/g)).toHaveLength(1);
  });

  it('counts, labels and ranges only what the window holds', () => {
    const svg = buildStepChart(document, points, presence, { width: 640, height: 200, start: t(6), end: t(10), currency: 'JPY' });
    expect(svg.querySelectorAll('circle')).toHaveLength(1);
    const label = svg.getAttribute('aria-label')!;
    expect(label).toContain('変更点 1 件');
    expect(label).toContain('最低 ￥120');
    expect(label).toContain('最高 ￥140');
    expect(label).not.toContain('￥100');
  });

  it('is the same drawing as before for a window that starts at the first change', () => {
    const whole = buildStepChart(document, points, presence, { width: 640, height: 200, start: t(0), end: t(10), currency: 'JPY' });
    expect(whole.getAttribute('aria-label')).toContain('変更点 3 件');
    expect(whole.querySelectorAll('circle')).toHaveLength(3);
    expect(whole.querySelector('path.eph-line')!.getAttribute('d')!.startsWith('M73.3 ')).toBe(true);
  });
});

describe('common price and inventory timeline (#145)', () => {
  const options = { width: 320, height: 200, currency: 'JPY', window: { start: t(0), end: t(365) } };
  const at = (svg: SVGSVGElement, time: number) => {
    const marker = svg.querySelector(`circle.eph-dot[data-observed-at="${time}"]`);
    expect(marker).not.toBeNull();
    return Number(marker!.getAttribute('cx'));
  };
  const labels = (svg: SVGSVGElement) => [...svg.querySelectorAll('text.eph-axis')]
    .filter(n => n.textContent?.includes('-')).map(n => [n.getAttribute('x'), n.textContent]);

  it('uses the same dates and coordinates when stock exists for only one of two stores', () => {
    const a = {
      id: 'a', label: 'A', start: t(15), end: t(310),
      points: [[t(15), 'exact', 100, 100], [t(60), 'exact', 90, 90], [t(310), 'exact', 80, 80]] as PricePointV1[],
      presence: [[t(15), 1]] as PresencePointV1[],
    };
    const step = buildStepChart(document, a.points, a.presence, { ...options, start: a.start, end: a.end });
    const comparison = buildComparisonChart(document, [a, {
      id: 'b', label: 'B', start: t(0), end: t(365), points: [[t(0), 'exact', 110, 110]], presence: [[t(0), 1]],
    }], options);
    const stock = buildInventoryChart(document, [{
      id: 'a', label: 'A', index: 0, start: t(15), end: t(310), points: [[t(15), 5], [t(60), 3], [t(310), 0]],
    }], { ...options, height: 110 });
    for (const chart of [step, comparison, stock]) {
      expect(labels(chart)).toEqual(labels(comparison));
      for (const day of [15, 60, 310]) {
        expect(at(chart, t(day))).toBeCloseTo(62 + 246 * (0.02 + 0.96 * day / 365), 6);
      }
    }
    // Each line stops at day 310 even though its axis extends to day 365.
    const x = at(step, t(310)).toFixed(1);
    for (const chart of [step, comparison, stock]) {
      const path = chart.querySelector('path.eph-line')!.getAttribute('d')!;
      expect(path.split('H').at(-1)?.split('V')[0]).toBe(x);
    }
  });

  it('clips the drawing and extrema to the selected period without using later observations', () => {
    const points: PricePointV1[] = [[t(0), 'exact', 100, 100], [t(40), 'exact', 50, 50], [t(41), 'exact', 999, 999]];
    const window = { start: t(10), end: t(40) };
    const svg = buildStepChart(document, points, [[t(0), 1]], { ...options, window, start: t(0), end: t(41) });
    expect(svg.getAttribute('aria-label')).toContain('最低 ￥50、最高 ￥100');
    expect(svg.querySelectorAll('.eph-dot')).toHaveLength(1);
    expect(at(svg, t(40))).toBeCloseTo(62 + 246 * 0.98, 5);
    const path = svg.querySelector('path.eph-line')!.getAttribute('d')!;
    expect(path).toMatch(/^M[\d.]+ [\d.]+H[\d.]+V[\d.]+$/);
  });

  it('shows a final relisting as an isolated dot on a single-store chart', () => {
    const svg = buildStepChart(document, [[t(0), 'exact', 100, 100]], [[t(0), 1], [t(1), 0], [t(365), 1]],
      { ...options, start: t(1), end: t(365) });
    expect(svg.querySelector('path.eph-line')).toBeNull();
    expect(svg.querySelectorAll('.eph-dot')).toHaveLength(1);
    expect(at(svg, t(365))).toBeCloseTo(62 + 246 * 0.98, 5);
    expect(svg.getAttribute('aria-label')).toContain('変更点 0 件');
  });

  it.each([0, 60_000])('keeps the same scale for a window of %i ms', (duration) => {
    const start = t(0), end = start + duration;
    const window = { start, end };
    const step = buildStepChart(document, [[start, 'exact', 100, 100]], [[start, 1]], { ...options, ...window, window });
    const stock = buildInventoryChart(document, [{
      id: 'a', label: 'A', index: 0, ...window, points: [[start, 3]],
    }], { ...options, height: 110, window });
    for (const chart of [step, stock]) {
      expect(at(chart, start)).toBeCloseTo(62 + 246 * (duration ? 0.02 : 0.5), 5);
      expect(labels(chart)).toEqual(labels(step));
      expect(labels(chart)).toHaveLength(duration ? 2 : 1);
      if (!duration) expect(chart.querySelector('path')).toBeNull();
    }
  });
});
