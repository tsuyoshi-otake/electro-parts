import { describe, expect, it } from 'vitest';
import { manifestPath, productPath, type ProductFileV1 } from '../../src/publisher/contract.ts';
import { cacheNamespace, productCacheKey } from '../../userscript/core/cache.ts';
import { DAY_MS } from '../../userscript/core/chartPeriod.ts';
import { DataClient, isCurrentRecord, type LoadState } from '../../userscript/core/dataClient.ts';
import { formatDateTime } from '../../userscript/core/format.ts';
import { observationStatus } from '../../userscript/core/observation.ts';
import { renderPanel } from '../../userscript/ui/panel.ts';
import { comparisonFixture } from './comparison-fixtures.ts';
import { fakeHost, json, sampleManifest, sampleProduct, sampleReady, T1 } from './helpers.ts';

const baseUrl = 'https://data.example.test';

function setup(product = sampleProduct(), manifest = sampleManifest(), now = T1) {
  const host = fakeHost(now);
  const { storeId, pageKey } = product;
  const url = `${baseUrl}/${productPath(storeId, pageKey)}`;
  host.routes.set(`${baseUrl}/${manifestPath(storeId)}`, json(manifest));
  host.routes.set(url, json(product));
  const client = new DataClient(host, { baseUrl });
  const load = async () => {
    const states: LoadState[] = [];
    await client.load(storeId, pageKey, (s) => states.push(s));
    const last = states.at(-1);
    if (last?.kind !== 'ready') throw new Error(`Unexpected terminal state ${last?.kind}`);
    return { states, last };
  };
  return { host, load, url };
}

describe('store observations and cache revalidation (#139)', () => {
  it.each([1, 2, 7, 30])('allows exactly two %i-day intervals, then warns', (days) => {
    const manifest = sampleManifest({ caveats: days === 7 ? ['sampling_interval_weekly'] : days === 30 ? ['sampling_interval'] : [] });
    if (days <= 2) manifest.observation.samplingIntervalDays = days;
    const end = T1 + 2 * days * DAY_MS;
    expect(observationStatus(manifest, sampleProduct(), end)).toBe('current');
    expect(observationStatus(manifest, sampleProduct(), end + 1)).toBe('delayed');
  });

  it('distinguishes an unknown observation from a stopped store', () => {
    const manifest = sampleManifest();
    manifest.observation.latestObservedAt = null;
    expect(observationStatus(manifest, null, T1)).toBe('unconfirmed');
    expect(observationStatus(null, sampleProduct(), T1)).toBe('unconfirmed');
    expect(observationStatus(sampleManifest({ caveats: ['observation_window'] }), sampleProduct(), T1)).toBe('stopped');
  });

  it('rechecks observation age on a warm hit and on unchanged publication, independent of the cache TTL', async () => {
    const manifest = sampleManifest({ caveats: [] });
    manifest.observation.samplingIntervalDays = 1;
    const { host, load } = setup(sampleProduct(), manifest, T1 + 2 * DAY_MS);
    expect(isCurrentRecord((await load()).last)).toBe(true);
    host.clock++;
    const warm = await load();
    expect(warm.states[0]).toMatchObject({ kind: 'ready', freshness: 'fresh', observationStatus: 'unconfirmed' });
    expect(warm.last).toMatchObject({ freshness: 'fresh', observationStatus: 'delayed' });
    expect(host.requests).toHaveLength(2);
    host.clock += 7 * 3_600_000;
    expect((await load()).last).toMatchObject({ freshness: 'fresh', observationStatus: 'delayed', storedAt: host.clock });
    expect(host.requests).toHaveLength(3);
  });

  it.each(['version', 'observation'])('never promotes a %s mismatch on a subsequent load', async (field) => {
    const product = sampleProduct();
    if (field === 'version') product.datasetVersion = 'older';
    else product.observation.latestObservedAt = T1 - 1;
    const { load, host, url } = setup(product);
    const { last } = await load();
    expect(last).toMatchObject({ observationStatus: 'mismatch', freshness: 'fresh', note: expect.any(String) });
    expect(isCurrentRecord(last)).toBe(false);
    host.routes.set(url, json(sampleProduct()));
    const corrected = await load();
    expect(corrected.states[0]).toEqual({ kind: 'loading' });
    expect(isCurrentRecord(corrected.last)).toBe(true);
  });

  it('ignores an older cached body with a newer version on the envelope', async () => {
    const { host, load } = setup();
    const key = productCacheKey('teststore', 'P1', cacheNamespace(baseUrl));
    host.store.set(key, JSON.stringify({ datasetVersion: 'v1', storedAt: T1, body: sampleProduct({ datasetVersion: 'older' }) }));
    const { states, last } = await load();
    expect(states[0]).toEqual({ kind: 'loading' });
    expect(last.product.datasetVersion).toBe('v1');
    expect(host.requests).toHaveLength(2);
  });
});

async function historicalRecord(product: ProductFileV1, reason: string) {
  const manifest = sampleManifest({ storeId: product.storeId, caveats: [] });
  if (reason !== 'stopped') manifest.observation.samplingIntervalDays = 1;
  if (reason === 'mismatch') manifest.datasetVersion = 'newer';
  const { load } = setup(product, manifest, reason === 'delayed' ? T1 + 3 * DAY_MS : T1);
  return (await load()).last;
}

describe.each(['own', 'related'])('historical %s store (#139)', (side) => {
  it.each([['delayed', '観測が遅れています'], ['stopped', '観測停止'], ['mismatch', '配信データが不一致']])(
    'keeps the history and dates the %s warning without ranking or subtracting prices', async (reason, label) => {
      const f = comparisonFixture();
      f.otherSegment.stats.current = { state: 'exact', minAmountMinor: 900, maxAmountMinor: 900 };
      const shadow = document.createElement('div').attachShadow({ mode: 'open' });
      const draw = (state: LoadState) => renderPanel({
        doc: document, dataBaseUrl: baseUrl, lazyChart: false, theme: 'light', onThemeChange: () => undefined, related: [f.entry],
      }, shadow, state, null, () => undefined);
      draw(sampleReady(f.current));
      expect(shadow.querySelector('.badge.cheapest')).not.toBeNull();
      expect(shadow.querySelector('.comparison-difference')).not.toBeNull();
      if (side === 'related') f.entry.state = await historicalRecord(f.other, reason);
      draw(side === 'own' ? await historicalRecord(f.current, reason) : sampleReady(f.current));
      const target = shadow.querySelector(side === 'own' ? 'section' : '.store-price')!;
      expect(target.textContent).toContain(`${label} · 最終観測 ${formatDateTime(T1)}`);
      expect(target.textContent).not.toMatch(/最新|現在|キャッシュ表示/);
      expect(shadow.querySelector('.badge.cheapest, .comparison-difference, .eph-comparison-chart')).toBeNull();
      expect(shadow.querySelector('.chart-box svg[role="img"]')).not.toBeNull();
      expect(shadow.querySelector('.store-price .hero-value')?.textContent).toContain('￥900');
      expect(shadow.querySelector('.store-price a')?.getAttribute('href')).toBe(f.entry.target.url);
    },
  );
});
