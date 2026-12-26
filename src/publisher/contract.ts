import type { StoreCapabilities } from '../core/capabilities.ts';
import type { AvailabilityState, PriceState, QuantitySemantics } from '../core/domain.ts';
import type { PriceBasis } from '../core/price.ts';

/**
 * Static data contract v1 — the ONLY thing the userscript and the publisher
 * share. Dependency free (no node built-ins) so it bundles into the
 * userscript unchanged.
 *
 * Versioning: `CONTRACT_VERSION` is semver. The major is part of every cache
 * key; a new major is published under a new `data/v<major>/` root so old and
 * new userscripts never read each other's files. Minor bumps only add
 * optional fields.
 */
export const CONTRACT_VERSION = '1.2.0';
export const CONTRACT_MAJOR = 1;

export const DATA_ROOT = `data/v${CONTRACT_MAJOR}`;
export const PRODUCT_PATH_TEMPLATE = 'products/{pageKey}.json';

export function storeDir(storeId: string): string {
  return `${DATA_ROOT}/stores/${storeId}`;
}

export function manifestPath(storeId: string): string {
  return `${storeDir(storeId)}/manifest.json`;
}

export function productPath(storeId: string, pageKey: string): string {
  return `${storeDir(storeId)}/${PRODUCT_PATH_TEMPLATE.replace('{pageKey}', pageKey)}`;
}

/** Compact tuples: times are UTC epoch milliseconds. */
export type PresencePointV1 = [t: number, present: 0 | 1];
export type PricePointV1 = [t: number, state: PriceState, minAmountMinor: number | null, maxAmountMinor: number | null];
export type AvailabilityPointV1 = [
  t: number,
  state: AvailabilityState,
  purchasable: boolean | null,
  quantitySemantics: QuantitySemantics,
  rawStatus: string | null,
];
export type InventoryPointV1 = [t: number, quantity: number | null];

export interface MetadataPointV1 {
  t: number;
  name: string;
  modelNumber: string | null;
  category: string | null;
  canonicalUrl: string;
  /** Name and model number changed together: possible identity reuse. */
  suspicious: boolean;
}

export interface PriceValueV1 {
  state: PriceState;
  minAmountMinor: number | null;
  maxAmountMinor: number | null;
}

export interface PriceWindowStatsV1 {
  /** Lowest price in effect while the basis was listed during the window. */
  minMinor: number;
  maxMinor: number;
}

export interface SegmentStatsV1 {
  current: PriceValueV1;
  currentSinceAt: number;
  previousDistinct: PriceValueV1 | null;
  change: { differenceMinor: number | null; percent: number | null; direction: 'up' | 'down' | 'flat' | 'unknown' };
  /** Over the whole observation window — never a claim about all-time prices. */
  observedMinMinor: number | null;
  observedMaxMinor: number | null;
  segmentStartAt: number;
  changePointCount: number;
  /** Trailing windows ending at the dataset's latest observation. `null` = nothing listed in the window. */
  windows: { d30: PriceWindowStatsV1 | null; d90: PriceWindowStatsV1 | null; d365: PriceWindowStatsV1 | null };
}

export interface SegmentV1 {
  basis: PriceBasis;
  /** The segment the UI shows first: matches the store's primary quote and is the most recently listed one. */
  primary: boolean;
  presence: PresencePointV1[];
  points: PricePointV1[];
  stats: SegmentStatsV1;
}

export interface InventoryV1 {
  semantics: QuantitySemantics;
  points: InventoryPointV1[];
  /** Only the most recent `points` are published when the series is long. */
  truncated: boolean;
  totalPoints: number;
  /**
   * Since 1.2.0. The store shows counts at or above this value as `N+`, so a
   * point equal to it means "at least this many". Absent when every count is
   * shown as it is. A field, not a third tuple element: 1.1 clients reject
   * points that are not `[t, quantity]`, and ignore unknown fields.
   */
  cappedAt?: number;
}

export interface OfferV1 {
  externalOfferId: string;
  offerKind: string;
  sku: string | null;
  variantName: string | null;
  presence: PresencePointV1[];
  segments: SegmentV1[];
  availability: AvailabilityPointV1[];
  inventory: InventoryV1;
}

export const CAVEAT_KEYS = [
  'observation_window',
  'sampling_interval',
  'sampling_interval_weekly',
  'sampling_interval_every_two_days',
  'sampling_interval_daily',
  'absence_not_discontinued',
  'site_reported_quantity',
  'quantity_semantics_unknown',
  'suspicious_identity',
] as const;
export type CaveatKey = (typeof CAVEAT_KEYS)[number];

/**
 * How often a store is observed. Stores are crawled at different rates --
 * a JSON catalogue costs ~54 requests, an HTML crawl ~2,700 -- so the
 * sampling caveat is per store, not per project.
 *
 * `stopped` is a store that is no longer observed at all (its site is gone):
 * its published history is regenerated as it stands, nothing crawls it, and
 * its dataset states no sampling interval, because there is none any more.
 */
export type ObservationCadence = 'daily' | 'weekly' | 'monthly' | 'stopped';

export interface ObservationWindowV1 {
  runCount: number;
  firstObservedAt: number | null;
  latestObservedAt: number | null;
}

export interface ManifestV1 {
  contractVersion: string;
  storeId: string;
  /** Identical in every file of one publication. Changes whenever any run is added. */
  datasetVersion: string;
  generatedAt: string;
  capabilities: StoreCapabilities;
  observation: ObservationWindowV1 & { latestCoverageId: string | null; samplingIntervalDays?: number };
  productCount: number;
  productPathTemplate: string;
  versions: { contract: string; sqliteSchema: number; sourceSchema: string | null };
  caveats: CaveatKey[];
}

export interface ProductFileV1 {
  contractVersion: string;
  datasetVersion: string;
  storeId: string;
  pageKey: string;
  externalProductId: string;
  generatedAt: string;
  observation: ObservationWindowV1;
  product: {
    firstSeenAt: number;
    lastSeenAt: number;
    /** Present in the latest run of the store. */
    listed: boolean;
    aliases: { kind: string; value: string }[];
    presence: PresencePointV1[];
    metadata: MetadataPointV1[];
    current: { name: string; modelNumber: string | null; category: string | null; canonicalUrl: string };
  };
  offers: OfferV1[];
  /** Product-specific caveats only; store-wide ones live in the manifest. */
  caveats: CaveatKey[];
}

// ---------------------------------------------------------------------------
// Structural validation (shared by publisher verification and the userscript)
// ---------------------------------------------------------------------------

const PRICE_STATES = new Set<string>(['exact', 'range', 'unavailable']);
const DIRECTIONS = new Set(['up', 'down', 'flat', 'unknown']);
const QUOTE_KINDS = new Set(['selling', 'compare_at']);
const TAX_TREATMENTS = new Set(['tax_included', 'tax_excluded', 'unknown']);
const AVAILABILITY = new Set<string>([
  'in_stock',
  'low_stock',
  'out_of_stock',
  'restocking',
  'preparing',
  'checking',
  'discontinued',
  'unknown',
  'not_displayed',
]);
const SEMANTICS = new Set<string>(['site_reported', 'reference', 'not_exposed', 'unknown']);
const CAVEATS = new Set<string>(CAVEAT_KEYS);

type Rec = Record<string, unknown>;

function checkFields(v: Rec, path: string, check: (value: unknown, at: string) => void, ...keys: string[]): void {
  for (const key of keys) check(v[key], `${path}.${key}`);
}

class Checker {
  readonly issues: string[] = [];

  fail(path: string, message: string): false {
    if (this.issues.length < 50) this.issues.push(`${path}: ${message}`);
    return false;
  }

  private expect<T>(type: string, valid: (v: unknown) => boolean) {
    return (v: unknown, path: string): v is T => valid(v) || this.fail(path, `expected ${type}`);
  }

  readonly obj = this.expect<Rec>('object', (v) => typeof v === 'object' && v !== null && !Array.isArray(v));
  readonly arr = this.expect<unknown[]>('array', Array.isArray);
  readonly str = this.expect<string>('string', (v) => typeof v === 'string');
  readonly strOrNull = this.expect<string | null>('string or null', (v) => v === null || typeof v === 'string');
  readonly bool = this.expect<boolean>('boolean', (v) => typeof v === 'boolean');
  readonly boolOrNull = this.expect<boolean | null>('boolean or null', (v) => v === null || typeof v === 'boolean');
  readonly int = this.expect<number>('integer', Number.isSafeInteger);
  readonly intOrNull = this.expect<number | null>('integer or null', (v) => v === null || Number.isSafeInteger(v));
  readonly time = this.expect<number>('epoch ms', (v) => Number.isSafeInteger(v) && (v as number) > 0);

  oneOf(v: unknown, set: Set<string>, path: string): v is string {
    return (typeof v === 'string' && set.has(v)) || this.fail(path, `unexpected value ${JSON.stringify(v)}`);
  }

  header(v: unknown, ...fields: string[]): v is Rec {
    if (!this.obj(v, '$')) return false;
    const version = v['contractVersion'];
    if (typeof version !== 'string' || !version.startsWith(`${CONTRACT_MAJOR}.`)) {
      this.fail('$.contractVersion', `expected major ${CONTRACT_MAJOR}`);
    }
    checkFields(v, '$', this.str, ...fields);
    return true;
  }

  finish(v: unknown): string[] {
    if (this.arr(v, '$.caveats')) {
      v.forEach((key, i) => this.oneOf(key, CAVEATS, `$.caveats[${i}]`));
    }
    return this.issues;
  }

  point(path: string, size: number, shape: string, check: (p: unknown[], at: string, validTime: boolean) => void) {
    return (p: unknown, i: number): void => {
      const at = `${path}[${i}]`;
      if (!this.arr(p, at) || p.length !== size) {
        this.fail(at, `expected ${shape}`);
        return;
      }
      const validTime = this.time(p[0], `${at}[0]`);
      check(p, at, validTime);
    };
  }

  ascending(v: unknown[], path: string): void {
    // Report ordering after all point errors, including times from malformed tuples.
    let last = -1;
    v.forEach((p, i) => {
      if (Array.isArray(p) && Number.isSafeInteger(p[0])) {
        if ((p[0] as number) <= last) this.fail(`${path}[${i}]`, 'times must be strictly ascending');
        last = p[0] as number;
      }
    });
  }
}

function checkPresence(c: Checker, v: unknown, path: string): void {
  if (!c.arr(v, path)) return;
  let last = -1;
  v.forEach(c.point(path, 2, '[t, 0|1]', (p, at, validTime) => {
    if (validTime) {
      if ((p[0] as number) <= last) c.fail(at, 'times must be strictly ascending');
      last = p[0] as number;
    }
    if (p[1] !== 0 && p[1] !== 1) c.fail(`${at}[1]`, 'expected 0 or 1');
  }));
}

function checkPriceValue(c: Checker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return;
  c.oneOf(v['state'], PRICE_STATES, `${path}.state`);
  checkFields(v, path, c.intOrNull, 'minAmountMinor', 'maxAmountMinor');
  if (v['state'] === 'unavailable' && (v['minAmountMinor'] !== null || v['maxAmountMinor'] !== null)) {
    c.fail(path, 'unavailable price must have null amounts');
  }
  if (v['state'] !== 'unavailable' && (v['minAmountMinor'] === null || v['maxAmountMinor'] === null)) {
    c.fail(path, 'priced state needs amounts');
  }
}

function checkStats(c: Checker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return;
  checkPriceValue(c, v['current'], `${path}.current`);
  c.time(v['currentSinceAt'], `${path}.currentSinceAt`);
  if (v['previousDistinct'] !== null) checkPriceValue(c, v['previousDistinct'], `${path}.previousDistinct`);
  if (c.obj(v['change'], `${path}.change`)) {
    c.intOrNull(v['change']['differenceMinor'], `${path}.change.differenceMinor`);
    const pct = v['change']['percent'];
    if (pct !== null && typeof pct !== 'number') c.fail(`${path}.change.percent`, 'expected number or null');
    c.oneOf(v['change']['direction'], DIRECTIONS, `${path}.change.direction`);
  }
  checkFields(v, path, c.intOrNull, 'observedMinMinor', 'observedMaxMinor');
  c.time(v['segmentStartAt'], `${path}.segmentStartAt`);
  c.int(v['changePointCount'], `${path}.changePointCount`);
  if (c.obj(v['windows'], `${path}.windows`)) {
    for (const key of ['d30', 'd90', 'd365']) {
      const window = v['windows'][key];
      const at = `${path}.windows.${key}`;
      if (window === null || !c.obj(window, at)) continue;
      checkFields(window, at, c.int, 'minMinor', 'maxMinor');
    }
  }
}

function checkSegment(c: Checker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return;
  const basis = v['basis'];
  if (c.obj(basis, `${path}.basis`)) {
    c.oneOf(basis['quoteKind'], QUOTE_KINDS, `${path}.basis.quoteKind`);
    c.oneOf(basis['taxTreatment'], TAX_TREATMENTS, `${path}.basis.taxTreatment`);
    c.str(basis['currency'], `${path}.basis.currency`);
    c.strOrNull(basis['unitLabel'], `${path}.basis.unitLabel`);
  }
  c.bool(v['primary'], `${path}.primary`);
  checkPresence(c, v['presence'], `${path}.presence`);
  const pointsPath = `${path}.points`;
  if (c.arr(v['points'], pointsPath)) {
    if (v['points'].length === 0) c.fail(pointsPath, 'a segment has at least one point');
    v['points'].forEach(c.point(pointsPath, 4, '[t, state, min, max]', (p, at) => {
      c.oneOf(p[1], PRICE_STATES, `${at}[1]`);
      c.intOrNull(p[2], `${at}[2]`);
      c.intOrNull(p[3], `${at}[3]`);
    }));
    c.ascending(v['points'], pointsPath);
  }
  checkStats(c, v['stats'], `${path}.stats`);
}

function checkOffer(c: Checker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return;
  checkFields(v, path, c.str, 'externalOfferId', 'offerKind');
  checkFields(v, path, c.strOrNull, 'sku', 'variantName');
  checkPresence(c, v['presence'], `${path}.presence`);
  if (c.arr(v['segments'], `${path}.segments`)) {
    v['segments'].forEach((s, i) => checkSegment(c, s, `${path}.segments[${i}]`));
    if (v['segments'].filter((s) => (s as Rec)['primary'] === true).length > 1) c.fail(`${path}.segments`, 'more than one primary segment');
  }
  const availabilityPath = `${path}.availability`;
  if (c.arr(v['availability'], availabilityPath)) {
    v['availability'].forEach(c.point(availabilityPath, 5, '[t, state, purchasable, semantics, rawStatus]', (p, at) => {
      c.oneOf(p[1], AVAILABILITY, `${at}[1]`);
      c.boolOrNull(p[2], `${at}[2]`);
      c.oneOf(p[3], SEMANTICS, `${at}[3]`);
      c.strOrNull(p[4], `${at}[4]`);
    }));
    c.ascending(v['availability'], availabilityPath);
  }
  if (c.obj(v['inventory'], `${path}.inventory`)) {
    const inv = v['inventory'];
    c.oneOf(inv['semantics'], SEMANTICS, `${path}.inventory.semantics`);
    c.bool(inv['truncated'], `${path}.inventory.truncated`);
    c.int(inv['totalPoints'], `${path}.inventory.totalPoints`);
    if (inv['cappedAt'] !== undefined && (!Number.isSafeInteger(inv['cappedAt']) || (inv['cappedAt'] as number) <= 0)) {
      c.fail(`${path}.inventory.cappedAt`, 'expected a positive integer');
    }
    const pointsPath = `${path}.inventory.points`;
    if (c.arr(inv['points'], pointsPath)) {
      inv['points'].forEach(c.point(pointsPath, 2, '[t, quantity]', (p, at) => {
        c.intOrNull(p[1], `${at}[1]`);
      }));
      c.ascending(inv['points'], pointsPath);
    }
  }
}

function checkObservation(c: Checker, v: unknown): void {
  if (!c.obj(v, '$.observation')) return;
  c.int(v['runCount'], '$.observation.runCount');
  for (const key of ['firstObservedAt', 'latestObservedAt']) {
    if (v[key] !== null) c.time(v[key], `$.observation.${key}`);
  }
}

function checkMetadata(c: Checker, path: string, read: (key: string) => unknown): void {
  c.str(read('name'), `${path}.name`);
  c.strOrNull(read('modelNumber'), `${path}.modelNumber`);
  c.strOrNull(read('category'), `${path}.category`);
  c.str(read('canonicalUrl'), `${path}.canonicalUrl`);
}

function checkCapabilities(c: Checker, v: unknown, path: string): void {
  if (!c.obj(v, path)) return;
  checkFields(
    v,
    path,
    c.bool,
    'supportsExactPrice',
    'supportsPriceRange',
    'supportsVariants',
    'supportsCompareAtPrice',
    'supportsTaxIncluded',
    'supportsTaxExcluded',
    'supportsAvailability',
    'supportsInventoryQuantity',
  );
  c.oneOf(v['inventoryQuantitySemantics'], SEMANTICS, `${path}.inventoryQuantitySemantics`);
  if (c.obj(v['primaryQuote'], `${path}.primaryQuote`)) {
    c.oneOf(v['primaryQuote']['quoteKind'], QUOTE_KINDS, `${path}.primaryQuote.quoteKind`);
    c.oneOf(v['primaryQuote']['taxTreatment'], TAX_TREATMENTS, `${path}.primaryQuote.taxTreatment`);
  }
}

/** Returns a list of problems; empty means `value` is a `ManifestV1` of this contract major. */
export function validateManifestV1(value: unknown): string[] {
  const c = new Checker();
  if (!c.header(value, 'storeId', 'datasetVersion', 'generatedAt')) return c.issues;
  checkCapabilities(c, value['capabilities'], '$.capabilities');
  checkObservation(c, value['observation']);
  if (c.obj(value['observation'], '$.observation')) c.strOrNull(value['observation']['latestCoverageId'], '$.observation.latestCoverageId');
  if (c.obj(value['observation'], '$.observation') && value['observation']['samplingIntervalDays'] !== undefined) {
    const days = value['observation']['samplingIntervalDays'];
    if (c.int(days, '$.observation.samplingIntervalDays') && days <= 0) c.fail('$.observation.samplingIntervalDays', 'expected positive days');
  }
  c.int(value['productCount'], '$.productCount');
  if (value['productPathTemplate'] !== PRODUCT_PATH_TEMPLATE) c.fail('$.productPathTemplate', 'unexpected template');
  if (c.obj(value['versions'], '$.versions')) {
    c.str(value['versions']['contract'], '$.versions.contract');
    c.int(value['versions']['sqliteSchema'], '$.versions.sqliteSchema');
    c.strOrNull(value['versions']['sourceSchema'], '$.versions.sourceSchema');
  }
  return c.finish(value['caveats']);
}

/** Returns a list of problems; empty means `value` is a `ProductFileV1` of this contract major. */
export function validateProductFileV1(value: unknown): string[] {
  const c = new Checker();
  if (!c.header(value, 'datasetVersion', 'storeId', 'pageKey', 'externalProductId', 'generatedAt')) return c.issues;
  checkObservation(c, value['observation']);
  if (c.obj(value['product'], '$.product')) {
    const p = value['product'];
    checkFields(p, '$.product', c.time, 'firstSeenAt', 'lastSeenAt');
    c.bool(p['listed'], '$.product.listed');
    if (c.arr(p['aliases'], '$.product.aliases')) {
      p['aliases'].forEach((a, i) => {
        const at = `$.product.aliases[${i}]`;
        if (c.obj(a, at)) checkFields(a, at, c.str, 'kind', 'value');
      });
    }
    checkPresence(c, p['presence'], '$.product.presence');
    if (c.arr(p['metadata'], '$.product.metadata')) {
      if (p['metadata'].length === 0) c.fail('$.product.metadata', 'at least one metadata point');
      p['metadata'].forEach((m, i) => {
        const at = `$.product.metadata[${i}]`;
        if (!c.obj(m, at)) return;
        c.time(m['t'], `${at}.t`);
        checkMetadata(c, at, (key) => m[key]);
        c.bool(m['suspicious'], `${at}.suspicious`);
      });
    }
    if (c.obj(p['current'], '$.product.current')) {
      checkMetadata(c, '$.product.current', (key) => (p['current'] as Rec)[key]);
    }
  }
  if (c.arr(value['offers'], '$.offers')) {
    if (value['offers'].length === 0) c.fail('$.offers', 'at least one offer');
    value['offers'].forEach((o, i) => checkOffer(c, o, `$.offers[${i}]`));
  }
  return c.finish(value['caveats']);
}

export function isManifestV1(value: unknown): value is ManifestV1 {
  return validateManifestV1(value).length === 0;
}

export function isProductFileV1(value: unknown): value is ProductFileV1 {
  return validateProductFileV1(value).length === 0;
}
