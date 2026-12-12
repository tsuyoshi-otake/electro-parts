import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { sanityCheck } from '../core/sanity.ts';
import { readRawSnapshotFile } from '../core/snapshotFile.ts';
import { parseUtcMs } from '../core/time.ts';
import { isImportable, mergeValidation } from '../core/validation.ts';
import { openDatabase, type Db } from '../db/connection.ts';
import { finalizeDatabase, verifyStateDir, type FinalizedState } from '../db/finalize.ts';
import { importSnapshot } from '../db/importSnapshot.ts';
import { compactInventory } from '../db/inventoryRetention.ts';
import { migrate } from '../db/migrations/index.ts';
import { latestSnapshotSummary } from '../db/sanitySummary.ts';
import { getStoreAdapter } from '../stores/registry.ts';
import { assertObserved, type PipelineConfig } from './config.ts';
import { acquirePreviousState, type PreviousStateSource } from './previousState.ts';

/** Reviewed in Git. Only the first snapshot can have a price-change exception,
 * and only against the precise predecessor that was reviewed with it. */
export interface RecoveryPlan {
  storeId: string;
  previousRawSha256: string;
  reviewedPriceChangeSha256: string;
  snapshots: { runId: string; rawSha256: string }[];
}

const PRICE_CHANGE = 'sanity.price_change_ratio';

function checkPlan(plan: RecoveryPlan, config: PipelineConfig): void {
  assertObserved(config);
  const hash = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (plan.storeId !== config.storeId || !hash(plan.previousRawSha256) || !Array.isArray(plan.snapshots)
    || !plan.snapshots.length || plan.snapshots[0]?.rawSha256 !== plan.reviewedPriceChangeSha256) {
    throw new Error('invalid store, predecessor or reviewed price-change SHA-256');
  }
  const runs = new Set<string>();
  for (const { runId, rawSha256 } of plan.snapshots) {
    if (typeof runId !== 'string' || !/^[1-9][0-9]*$/.test(runId) || runs.has(runId) || !hash(rawSha256)) {
      throw new Error('invalid or duplicate recovery input');
    }
    runs.add(runId);
  }
}

async function replay(db: Db, plan: RecoveryPlan, config: PipelineConfig, snapshots: string): Promise<void> {
  const { storeId } = plan;
  const adapter = getStoreAdapter(storeId);
  const last = db.prepare('SELECT observed_at, raw_sha256 FROM crawl_runs WHERE store_id = ? ORDER BY observed_at DESC LIMIT 1').get(storeId);
  if (last?.['raw_sha256'] !== plan.previousRawSha256) throw new Error('recovery predecessor changed or plan already applied');
  let previousTime = last['observed_at'] as number;
  const rejected = db.prepare('SELECT reason_json FROM rejected_runs WHERE store_id = ? AND raw_sha256 = ? ORDER BY rejected_id DESC LIMIT 1');
  for (const [index, entry] of plan.snapshots.entries()) {
    const file = await readRawSnapshotFile(path.join(snapshots, entry.runId + '.json.gz'));
    if (file.rawSha256 !== entry.rawSha256) throw new Error('snapshot SHA-256 mismatch for run ' + entry.runId);
    const rejection = rejected.get(storeId, file.rawSha256);
    const errors = rejection && JSON.parse(String(rejection['reason_json'])).errors;
    if (!Array.isArray(errors) || errors.length !== 1 || errors[0]?.code !== PRICE_CHANGE) {
      throw new Error('missing matching price-only quarantine for run ' + entry.runId);
    }
    const validation = adapter.validateRaw(file.json);
    if (!isImportable(validation)) throw new Error('invalid snapshot for run ' + entry.runId);
    const snapshot = adapter.normalize(file.json, file.rawSha256);
    const observedAt = parseUtcMs(snapshot.observedAt);
    if (snapshot.storeId !== storeId || observedAt <= previousTime) throw new Error('wrong store or non-ascending observation');
    const before = latestSnapshotSummary(db, storeId, adapter.capabilities);
    if (!before || before.coverageId !== snapshot.coverageId) throw new Error('recovery coverage changed');
    const sanity = sanityCheck(snapshot, before, config.sanity, adapter.capabilities);
    if (index === 0 && sanity.errors.length === 1 && sanity.errors[0]?.code === PRICE_CHANGE) {
      const [issue] = sanity.errors;
      sanity.warnings.push({ code: 'recovery.reviewed_price_change', message: 'Reviewed run ' + entry.runId + ' (' + file.rawSha256 + '): ' + issue.message });
      sanity.errors = [];
    }
    const merged = mergeValidation(validation, sanity);
    if (!isImportable(merged)) throw new Error('quarantined run ' + entry.runId + ': ' + merged.errors.map(e => e.code).join(', '));
    const result = importSnapshot(db, snapshot, { capabilities: adapter.capabilities, validation: merged });
    if (result.status !== 'imported') throw new Error('expected a new observation for run ' + entry.runId);
    previousTime = observedAt;
  }
  compactInventory(db, { storeId, retentionDays: config.inventory.retentionDays });
}

/** Run on an isolated copy. A failure at any point discards the entire batch.
 * The caller supplies a new state directory, never the live publication. */
export async function recoverQuarantine(plan: RecoveryPlan, config: PipelineConfig,
  options: { snapshots: string; previous: PreviousStateSource; out: string }): Promise<FinalizedState> {
  checkPlan(plan, config);
  const parent = path.dirname(options.out);
  await mkdir(parent, { recursive: true });
  const work = await mkdtemp(path.join(parent, '.recovery-'));
  try {
    const { workingDbPath } = await acquirePreviousState(options.previous, work, false, undefined, config.previousStateTimeoutMs);
    const db = openDatabase(workingDbPath);
    try {
      migrate(db);
      await replay(db, plan, config, options.snapshots);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('foreign key check failed after recovery');
      await mkdir(options.out); // Exclusive. Never overwrite a pre-existing state.
      try {
        await finalizeDatabase(db, options.out);
        return await verifyStateDir(options.out);
      } catch (error) {
        await rm(options.out, { recursive: true, force: true });
        throw error;
      }
    } finally {
      db.close();
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
