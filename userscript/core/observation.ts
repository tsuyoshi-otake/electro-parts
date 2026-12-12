import type { ManifestV1, ProductFileV1 } from '../../src/publisher/contract.ts';
import { DAY_MS } from './chartPeriod.ts';
import { formatDateTime } from './format.ts';

export type ObservationStatus = 'current' | 'delayed' | 'stopped' | 'unconfirmed' | 'mismatch';

/** See the publisher's SAMPLING table. In v1 an omitted interval and no sampling caveat mean stopped. */
function intervalDays(manifest: ManifestV1): number | null {
  const { samplingIntervalDays } = manifest.observation;
  if (samplingIntervalDays !== undefined) return samplingIntervalDays;
  if (manifest.caveats.includes('sampling_interval_daily')) return 1;
  if (manifest.caveats.includes('sampling_interval_every_two_days')) return 2;
  if (manifest.caveats.includes('sampling_interval_weekly')) return 7;
  if (manifest.caveats.includes('sampling_interval')) return 30;
  return null;
}

/** A cache hit or a new publication cannot advance the time the store was actually observed. */
export function observationStatus(manifest: ManifestV1 | null, product: ProductFileV1 | null, now: number): ObservationStatus {
  if (!manifest) return 'unconfirmed';
  const latest = manifest.observation.latestObservedAt;
  if (product && (product.datasetVersion !== manifest.datasetVersion || product.observation.latestObservedAt !== latest)) return 'mismatch';
  const days = intervalDays(manifest);
  if (days === null) return 'stopped';
  if (latest === null) return 'unconfirmed';
  return now - latest > 2 * days * DAY_MS ? 'delayed' : 'current';
}

export function observationWarning(status: ObservationStatus, latest: number | null): string | null {
  if (status === 'current') return null;
  const reason = {
    delayed: '観測が遅れています',
    stopped: '観測停止',
    unconfirmed: '観測状況を未確認',
    mismatch: '配信データが不一致',
  }[status];
  return `${reason} · ${latest === null ? '観測日時不明' : `最終観測 ${formatDateTime(latest)}`}`;
}
