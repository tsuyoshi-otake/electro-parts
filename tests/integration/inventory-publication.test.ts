import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openInMemory, type Db } from '../../src/db/connection.ts';
import { finalizeDatabase } from '../../src/db/finalize.ts';
import { importSnapshot } from '../../src/db/importSnapshot.ts';
import { compactInventory } from '../../src/db/inventoryRetention.ts';
import { migrate, SQLITE_SCHEMA_VERSION } from '../../src/db/migrations/index.ts';
import { readStoreHistory } from '../../src/db/read.ts';
import { parsePipelineConfig } from '../../src/pipeline/config.ts';
import { verifyPublication } from '../../src/pipeline/verifyPublication.ts';
import { manifestPath, productPath } from '../../src/publisher/contract.ts';
import { generateStoreDataset } from '../../src/publisher/generate.ts';
import { writeStoreDataset } from '../../src/publisher/write.ts';
import { DataClient, type LoadState } from '../../userscript/core/dataClient.ts';
import { day, dayMs, SYNTHETIC_CAPABILITIES, syntheticSnapshot } from '../helpers/synthetic.ts';
import { fakeHost, json } from '../userscript/helpers.ts';

const now = () => new Date(dayMs(404));
const config = parsePipelineConfig({ storeId: 'active', collector: {}, observation: { cadence: 'daily' } });

function seed(db: Db, storeId: string) {
  for (let i = 0; i < 4; i++) {
    importSnapshot(db, syntheticSnapshot(day(i), [{ id: 'a', quantity: 10 - i }], { storeId }), {
      capabilities: SYNTHETIC_CAPABILITIES,
    });
  }
}

const publish = (db: Db, storeId: string, generatedAt = day(404)) =>
  generateStoreDataset(readStoreHistory(db, storeId), {
    generatedAt, sqliteSchemaVersion: SQLITE_SCHEMA_VERSION, sourceSchemaVersion: 'test',
    observationCadence: storeId === 'archive' ? 'stopped' : 'daily',
  });

describe('inventory retention and publication (#133)', () => {
  it.each([['active', 'long'], ['long', 'active']])('isolates short, long and stopped stores when processing %s before %s', (first, second) => {
    const db = openInMemory();
    try {
      migrate(db);
      for (const store of ['active', 'long', 'archive']) seed(db, store);
      const archive = publish(db, 'archive');
      for (const storeId of [first, second]) {
        compactInventory(db, { storeId, retentionDays: storeId === 'active' ? 400 : 500, now });
      }
      expect(publish(db, 'archive')).toEqual(archive);
      expect(publish(db, 'long').products[0]!.offers[0]!.inventory.totalPoints).toBe(4);
      expect(publish(db, 'active').products[0]!.offers[0]!.inventory.points).toEqual([[dayMs(3), 7]]);
    } finally { db.close(); }
  });

  it('rejects the pre-compaction site against the new DB and refreshes a warm cache only on a semantic change', async () => {
    const db = openInMemory();
    const dir = await mkdtemp(path.join(tmpdir(), 'ep-retention-'));
    try {
      migrate(db);
      seed(db, 'active');
      const before = publish(db, 'active');
      await writeStoreDataset(dir, before);
      const host = fakeHost();
      const baseUrl = 'https://data.example.test/site';
      async function load(data: typeof before, expected = data.products[0]) {
        host.routes.set(`${baseUrl}/${manifestPath('active')}`, json(data.manifest));
        host.routes.set(`${baseUrl}/${productPath('active', 'a')}`, json(data.products[0]));
        host.requests.length = 0;
        host.clock += 7 * 3_600_000;
        const states: LoadState[] = [];
        await new DataClient(host, { baseUrl }).load('active', 'a', (s) => states.push(s));
        expect(states.at(-1)).toMatchObject({ kind: 'ready', freshness: 'fresh', product: expected });
      }
      await load(before);
      compactInventory(db, { storeId: 'active', retentionDays: 400, now });
      await finalizeDatabase(db, path.join(dir, 'state'), now);
      await expect(verifyPublication(dir, config)).rejects.toThrow(/does not match bundled state/);
      const after = publish(db, 'active');
      expect(after.manifest.datasetVersion).not.toBe(before.manifest.datasetVersion);
      await writeStoreDataset(dir, after);
      await expect(verifyPublication(dir, config)).resolves.toMatchObject({ datasetVersion: after.manifest.datasetVersion });
      await load(after);
      expect(host.requests).toHaveLength(2);
      expect(compactInventory(db, { storeId: 'active', retentionDays: 400, now }).samplesCompacted).toBe(0);
      const next = publish(db, 'active', day(405));
      expect(next.manifest.datasetVersion).toBe(after.manifest.datasetVersion);
      await load(next, after.products[0]);
      expect(host.requests).toHaveLength(1);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
