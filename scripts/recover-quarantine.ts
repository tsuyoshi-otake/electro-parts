import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { assertStoreId } from '../src/core/identity.ts';
import { loadPipelineConfig } from '../src/pipeline/config.ts';
import { recoverQuarantine, type RecoveryPlan } from '../src/pipeline/recover.ts';

const { values } = parseArgs({ options: {
  plan: { type: 'string' }, snapshots: { type: 'string' }, out: { type: 'string' }, 'previous-dir': { type: 'string' },
} });
if (!values.plan || !values.snapshots || !values.out) {
  throw new Error('usage: recover-quarantine.ts --plan FILE --snapshots DIR --out NEW_DIR [--previous-dir STATE]');
}
const plan = JSON.parse(await readFile(values.plan, 'utf8')) as RecoveryPlan;
const config = await loadPipelineConfig('config/' + assertStoreId(plan.storeId) + '.json');
const previous = values['previous-dir'] ? { dir: values['previous-dir'] } : { url: config.previousStateUrl ?? '' };
if (previous.url === '') throw new Error('no source for the previous state');
const state = await recoverQuarantine(plan, config, { snapshots: values.snapshots, previous, out: values.out });
console.log(JSON.stringify({ store: plan.storeId, reviewed: plan.reviewedPriceChangeSha256, recovered: plan.snapshots.length,
  observations: state.stores[plan.storeId], sha256: state.sha256 }));
