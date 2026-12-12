import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRawSnapshotFile, writeRawSnapshotFile } from '../../src/core/snapshotFile.ts';
import { openDatabase } from '../../src/db/connection.ts';
import { finalizeDatabase, STATE_DB_FILE_NAME, verifyStateDir } from '../../src/db/finalize.ts';
import { readStoreHistory } from '../../src/db/read.ts';
import { parsePipelineConfig } from '../../src/pipeline/config.ts';
import { recoverQuarantine, type RecoveryPlan } from '../../src/pipeline/recover.ts';
import { runPipeline, SITE_STATE_DIR } from '../../src/pipeline/run.ts';
import { syntheticItem } from '../helpers/akizukiHtml.ts';
import { addListing, FAKE_BASE, fakeSite, transportFor } from '../helpers/fakeAkizukiSite.ts';

describe('reviewed price-change quarantine recovery (#128)', () => {
  const config = parsePipelineConfig({
    storeId: 'akizuki',
    collector: { userAgent: 'electro-parts test agent', baseUrl: FAKE_BASE, listingKinds: ['r'], minIntervalMs: 500, jitterMs: 0 },
    previousStateUrl: null,
  });
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'ep-recovery-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  // Both later crawls were rejected against the original price. Only the
  // first change is reviewed. The second must stand on its own after replay.
  async function fixture(secondPrice = 200) {
    const previous = { dir: path.join(root, 'site', SITE_STATE_DIR) };
    const snapshots = path.join(root, 'inputs');
    const out = path.join(root, 'recovered');
    await mkdir(snapshots);
    let clock = Date.parse('2026-09-07T03:00:00.000Z');
    const crawl = async (priceYen: number, bootstrap: boolean) => {
      const site = fakeSite();
      const items = Array.from({ length: 5 }, (_, i) => syntheticItem(i + 1, { priceYen }));
      addListing(site, { kind: 'r', slug: 'rkit' }, '組立キット', items, 10);
      const { report } = await runPipeline({
        config, cwd: root, bootstrap, previous,
        deps: { log: () => undefined, now: () => new Date(clock += 1000), transport: transportFor(site), sleep: async () => undefined, random: () => 0 },
      });
      expect(report.outcome).toBe(bootstrap ? 'published' : 'quarantined');
      const file = path.join(root, report.snapshotPath!);
      return { file, rawSha256: (await readRawSnapshotFile(file)).rawSha256 };
    };
    const baseline = await crawl(100, true);
    const quarantines = [await crawl(200, false), await crawl(secondPrice, false)];
    const entries = quarantines.map(({ rawSha256 }, i) => ({ runId: String(101 + i), rawSha256 }));
    for (const [i, entry] of entries.entries()) {
      await copyFile(quarantines[i]!.file, path.join(snapshots, entry.runId + '.json.gz'));
    }
    const state = await verifyStateDir(previous.dir);
    expect(state.stores[config.storeId]?.runCount).toBe(1);
    const db = openDatabase(path.join(previous.dir, state.fileName), { readOnly: true });
    try {
      const rows = db.prepare('SELECT raw_sha256, reason_json FROM rejected_runs ORDER BY rejected_id').all();
      expect(rows.map(row => row['raw_sha256'])).toEqual(entries.map(e => e.rawSha256));
      for (const row of rows) {
        expect(JSON.parse(String(row['reason_json'])).errors).toEqual([expect.objectContaining({ code: 'sanity.price_change_ratio' })]);
      }
    } finally { db.close(); }
    const plan: RecoveryPlan = {
      storeId: config.storeId, previousRawSha256: baseline.rawSha256,
      reviewedPriceChangeSha256: entries[0]!.rawSha256, snapshots: entries,
    };
    return { plan, options: { snapshots, previous, out } };
  }

  async function expectFailure({ plan, options }: Awaited<ReturnType<typeof fixture>>, reason: RegExp) {
    const before = await verifyStateDir(options.previous.dir);
    await expect(recoverQuarantine(plan, config, options)).rejects.toThrow(reason);
    await expect(stat(options.out)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await verifyStateDir(options.previous.dir)).toEqual(before);
    expect((await readdir(root)).filter(name => name.startsWith('.recovery-'))).toEqual([]);
  }

  it('accepts both original hashes in order, records only one exception and refuses a replay', async () => {
    const { plan, options } = await fixture();
    const before = await verifyStateDir(options.previous.dir);
    const recovered = await recoverQuarantine(plan, config, options);
    expect(await verifyStateDir(options.previous.dir)).toEqual(before);
    expect(await verifyStateDir(options.out)).toEqual(recovered);
    expect(recovered.stores[config.storeId]?.runCount).toBe(3);
    const db = openDatabase(path.join(options.out, recovered.fileName), { readOnly: true });
    try {
      const history = readStoreHistory(db, config.storeId);
      expect(history.runs.map(r => r.rawSha256)).toEqual([plan.previousRawSha256, ...plan.snapshots.map(s => s.rawSha256)]);
      expect(history.products[0]!.offers[0]!.bases[0]!.prices.map(p => p.state.minAmountMinor)).toEqual([100, 200]);
      const runs = db.prepare('SELECT validation_json FROM crawl_runs ORDER BY observed_at').all();
      expect(runs.map(row => JSON.parse(String(row['validation_json'])).warnings
        .filter((w: { code: string }) => w.code === 'recovery.reviewed_price_change'))).toEqual([
        [], [expect.objectContaining({ message: expect.stringContaining(plan.reviewedPriceChangeSha256) })], [],
      ]);
    } finally { db.close(); }
    await expectFailure({ plan, options: { ...options, previous: { dir: options.out }, out: path.join(root, 'repeat') } }, /predecessor changed|already applied/);
    await expect(recoverQuarantine(plan, config, options)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await verifyStateDir(options.out)).toEqual(recovered);
  });

  it('requires the exception to bind the first file, not a later reviewed hash', async () => {
    const input = await fixture();
    input.plan.reviewedPriceChangeSha256 = input.plan.snapshots[1]!.rawSha256;
    await expectFailure(input, /reviewed price-change SHA-256/);
  });

  it('discards the first accepted run if the next file was substituted', async () => {
    const input = await fixture();
    await copyFile(path.join(input.options.snapshots, '101.json.gz'), path.join(input.options.snapshots, '102.json.gz'));
    await expectFailure(input, /snapshot SHA-256 mismatch for run 102/);
  });

  it('requires the published database to attest to the price-only rejection independently of the plan', async () => {
    const input = await fixture();
    const file = path.join(input.options.snapshots, '102.json.gz');
    const { json } = await readRawSnapshotFile(file);
    const changed = await writeRawSnapshotFile(file, { ...(json as object), retrievedAt: '2026-09-08T03:00:00.000Z' });
    input.plan.snapshots[1]!.rawSha256 = changed.rawSha256;
    await expectFailure(input, /missing matching price-only quarantine for run 102/);
  });

  it('refuses reverse observation order even when both hashes match their quarantines', async () => {
    const input = await fixture();
    input.plan.snapshots.reverse();
    input.plan.reviewedPriceChangeSha256 = input.plan.snapshots[0]!.rawSha256;
    await expectFailure(input, /non-ascending observation/);
  });

  it('does not extend the price-change exception to a second jump', async () => {
    await expectFailure(await fixture(300), /quarantined run 102: sanity\.price_change_ratio/);
  });

  it('revalidates structure even for bytes matching both a reviewed hash and a prior price-only rejection', async () => {
    const input = await fixture();
    const file = path.join(input.options.snapshots, '101.json.gz');
    const { json } = await readRawSnapshotFile(file);
    const { rawSha256 } = await writeRawSnapshotFile(file, { ...(json as object), complete: false });
    // Simulate a legacy rejection that did not catch this structural error.
    const copy = path.join(root, 'legacy.sqlite');
    await copyFile(path.join(input.options.previous.dir, STATE_DB_FILE_NAME), copy);
    const db = openDatabase(copy);
    try {
      db.prepare('UPDATE rejected_runs SET raw_sha256 = ? WHERE raw_sha256 = ?').run(rawSha256, input.plan.reviewedPriceChangeSha256);
      input.options.previous.dir = path.join(root, 'legacy');
      await finalizeDatabase(db, input.options.previous.dir);
    } finally { db.close(); }
    input.plan.snapshots[0]!.rawSha256 = input.plan.reviewedPriceChangeSha256 = rawSha256;
    await expectFailure(input, /invalid snapshot for run 101/);
  });
});
