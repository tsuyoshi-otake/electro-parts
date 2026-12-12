import { describe, expect, it } from 'vitest';
import { AKIZUKI_CAPABILITIES } from '../../src/adapters/akizuki/capabilities.ts';
import { sanityCheck, summarizeForSanity } from '../../src/core/sanity.ts';
import { openInMemory } from '../../src/db/connection.ts';
import { importSnapshot } from '../../src/db/importSnapshot.ts';
import { migrate } from '../../src/db/migrations/index.ts';
import { latestSnapshotSummary } from '../../src/db/sanitySummary.ts';
import { loadAkizukiNormalized } from '../helpers/fixtures.ts';
import { day, quote, syntheticSnapshot, SYNTHETIC_CAPABILITIES } from '../helpers/synthetic.ts';

describe('sanity summary reconstructed from the database', () => {
  it('equals the summary of the snapshot that was imported last (real data)', async () => {
    const aug = await loadAkizukiNormalized('aug');
    const sep = await loadAkizukiNormalized('sep');
    const db = openInMemory();
    migrate(db);
    expect(latestSnapshotSummary(db, 'akizuki')).toBeNull();
    importSnapshot(db, aug, { capabilities: AKIZUKI_CAPABILITIES });
    const fromDb = latestSnapshotSummary(db, 'akizuki')!;
    const direct = summarizeForSanity(aug);
    expect(fromDb.observedAt).toBe(direct.observedAt);
    expect(fromDb.coverageId).toBe(direct.coverageId);
    expect(fromDb.itemCount).toBe(direct.itemCount);
    expect(fromDb.primaryPriceByProduct.size).toBe(direct.primaryPriceByProduct.size);
    let mismatches = 0;
    for (const [id, key] of direct.primaryPriceByProduct) if (fromDb.primaryPriceByProduct.get(id) !== key) mismatches += 1;
    expect(mismatches).toBe(0);
    // Hence the sanity verdict on the next snapshot is identical either way.
    const viaDb = sanityCheck(sep, fromDb);
    const viaSnapshot = sanityCheck(sep, direct);
    expect(viaDb).toEqual(viaSnapshot);
    expect(viaDb.metrics['primaryPriceChanges']).toBe(168);
    db.close();
  });

  it('describes the latest *observed* run, not the latest imported one, and ignores absent products', () => {
    const db = openInMemory();
    migrate(db);
    const d1 = syntheticSnapshot(day(1), [
      { id: 'a', quotes: [quote(100)] },
      { id: 'b', quotes: [quote(200)] },
    ]);
    const d3 = syntheticSnapshot(day(3), [
      { id: 'a', quotes: [quote(110)] },
      { id: 'c', quotes: [quote(300)] },
    ]);
    const d2 = syntheticSnapshot(day(2), [{ id: 'a', quotes: [quote(105)] }]);
    importSnapshot(db, d1, { capabilities: SYNTHETIC_CAPABILITIES });
    importSnapshot(db, d3, { capabilities: SYNTHETIC_CAPABILITIES });
    importSnapshot(db, d2, { capabilities: SYNTHETIC_CAPABILITIES }); // out of order
    const s = latestSnapshotSummary(db, d1.storeId)!;
    expect(s.observedAt).toBe(d3.observedAt);
    expect(s.itemCount).toBe(2);
    expect([...s.primaryPriceByProduct.keys()].sort()).toEqual(['a', 'c']);
    expect(s.primaryPriceByProduct).toEqual(summarizeForSanity(d3).primaryPriceByProduct);
    db.close();
  });

  it('uses only listed offers and bases and carries an unchanged price across a gap', () => {
    const db = openInMemory();
    try {
      migrate(db);
      const active = [quote(120, null, { quoteKind: 'compare_at' }), quote(110, 'bag'), quote(90, 'each')];
      const older = syntheticSnapshot(day(0), [
        { id: 'a', offers: [{ offerId: 'a', price: 10 }, { offerId: 'b', quotes: [quote(20, null), ...active] }] },
        { id: 'gone', price: 30 },
      ]);
      const latest = syntheticSnapshot(day(2), [
        { id: 'a', offers: [{ offerId: 'z', price: 40 }, { offerId: 'b', quotes: active }] },
        { id: 'empty', offers: [{ offerId: 'a', quotes: [] }, { offerId: 'b', price: 50 }] },
        { id: 'range', price: [70, 80] },
        { id: 'unknown', price: null },
      ]);
      const options = { capabilities: SYNTHETIC_CAPABILITIES };
      importSnapshot(db, older, options);
      importSnapshot(db, latest, options);
      importSnapshot(db, syntheticSnapshot(day(1), [{ id: 'gone' }]), options);
      importSnapshot(db, syntheticSnapshot(day(3), [{ id: 'a', price: 999 }], { storeId: 'other' }), options);
      const summary = latestSnapshotSummary(db, latest.storeId)!;
      expect(summary).toEqual(summarizeForSanity(latest, options.capabilities));
      expect(summary.itemCount).toBe(4);
      expect(summary.primaryPriceByProduct.get('a')).toBe(
        ['selling', 'tax_included', 'JPY', 'bag'].join(String.fromCharCode(0)) + '|exact:110:110',
      );
      expect(summary.primaryPriceByProduct.has('empty')).toBe(false);
      expect(summary.primaryPriceByProduct.has('gone')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('selects the same primary policy on both sides, including after a policy change', () => {
    const db = openInMemory();
    try {
      migrate(db);
      const snapshot = (d: number, selling: number, reference: number) => syntheticSnapshot(day(d), [
        { id: 'a', quotes: [
          quote(reference, null, { quoteKind: 'compare_at' }),
          quote(75, null, { taxTreatment: 'tax_excluded' }),
          quote(selling),
        ] },
      ]);
      const caps = SYNTHETIC_CAPABILITIES;
      const first = snapshot(0, 100, 120);
      importSnapshot(db, first, { capabilities: caps });
      const fromDb = latestSnapshotSummary(db, first.storeId)!;
      expect(fromDb).toEqual(summarizeForSanity(first, caps));
      expect(sanityCheck(snapshot(1, 100, 130), fromDb, undefined, caps).errors).toEqual([]);
      const changed = sanityCheck(snapshot(1, 80, 120), fromDb, undefined, caps);
      expect(changed.errors.map(e => e.code)).toEqual(['sanity.price_change_ratio']);
      const nextPolicy = { ...caps, primaryQuote: { ...caps.primaryQuote, taxTreatment: 'tax_excluded' as const } };
      const withNextPolicy = latestSnapshotSummary(db, first.storeId, nextPolicy)!;
      expect(withNextPolicy).toEqual(summarizeForSanity(first, nextPolicy));
      expect(withNextPolicy.primaryPriceByProduct.get('a')).toContain('|exact:75:75');
      expect(sanityCheck(snapshot(1, 80, 120), withNextPolicy, undefined, nextPolicy).errors).toEqual([]);
    } finally {
      db.close();
    }
  });
});
