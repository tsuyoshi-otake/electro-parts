import { createHash } from 'node:crypto';
import type { StoreCapabilities } from '../core/capabilities.ts';
import { sha256Hex, canonicalJson } from '../core/hash.ts';
import { stateAt, type ChangePoint } from '../core/history.ts';
import { isSafeKey } from '../core/identity.ts';
import type { PricePoint } from '../core/price.ts';
import { computeSegmentStats, windowStats } from '../core/stats.ts';
import type { BasisHistory, OfferHistory, ProductHistory, StoreHistory } from '../db/read.ts';
import {
  CONTRACT_VERSION,
  PRODUCT_PATH_TEMPLATE,
  type CaveatKey,
  type ManifestV1,
  type ObservationCadence,
  type OfferV1,
  type PresencePointV1,
  type PriceValueV1,
  type ProductFileV1,
  type SegmentStatsV1,
  type SegmentV1,
} from './contract.ts';

export interface GenerateOptions {
  /** ISO timestamp stamped into every file; does not affect `datasetVersion`. */
  generatedAt: string;
  sqliteSchemaVersion: number;
  /** Source snapshot schema version of the latest run, for the manifest. */
  sourceSchemaVersion: string | null;
  /** Most recent inventory points kept per offer. */
  inventoryPointLimit?: number;
  /** How often this store is observed; selects the sampling caveat. Default monthly. */
  observationCadence?: ObservationCadence;
}

export interface StoreDataset {
  manifest: ManifestV1;
  products: ProductFileV1[];
}

export const DEFAULT_INVENTORY_POINT_LIMIT = 730;
/** Bump whenever unchanged history/config would produce meaningfully different payloads. */
export const DATASET_GENERATOR_VERSION = 2;

const DAY_MS = 86_400_000;

function publishedInventory(offer: OfferHistory, limit: number) {
  const points = offer.inventory;
  return points.length > limit ? points.slice(points.length - limit) : points;
}

/** Retention can change inventory without changing a single run. Hash only
 * the published tail and its total, in the reader's external-key order. */
function inventoryDigest(products: readonly ProductHistory[], limit: number): string {
  const hash = createHash('sha256');
  for (const product of products) {
    for (const offer of product.offers) {
      if (!offer.inventory.length) continue;
      hash.update(JSON.stringify([product.externalProductId, offer.externalOfferId, offer.inventory.length, publishedInventory(offer, limit)]));
    }
  }
  return hash.digest('hex');
}

/**
 * Identifies one publication. Imported runs and output-semantic inputs are
 * included, while timestamps that do not affect payload meaning are excluded.
 */
export function datasetVersionOf(
  history: StoreHistory,
  options: Omit<GenerateOptions, 'generatedAt'> = { sqliteSchemaVersion: 0, sourceSchemaVersion: null },
): string {
  const runs = history.runs.map((r) => [r.observedAt, r.normalizedHash]);
  const inventoryPointLimit = options.inventoryPointLimit ?? DEFAULT_INVENTORY_POINT_LIMIT;
  const output = {
    generator: DATASET_GENERATOR_VERSION,
    sqliteSchemaVersion: options.sqliteSchemaVersion,
    sourceSchemaVersion: options.sourceSchemaVersion,
    inventoryPointLimit,
    inventory: inventoryDigest(history.products, inventoryPointLimit),
    capabilities: history.capabilities,
    observationCadence: options.observationCadence ?? 'monthly',
  };
  return sha256Hex(canonicalJson({ contract: CONTRACT_VERSION, storeId: history.storeId, runs, output })).slice(0, 16);
}

/** Pure, deterministic transformation of a store history into contract v1 files. */
export function generateStoreDataset(history: StoreHistory, options: GenerateOptions): StoreDataset {
  const limit = options.inventoryPointLimit ?? DEFAULT_INVENTORY_POINT_LIMIT;
  const { generatedAt: _generatedAt, ...versionOptions } = options;
  const datasetVersion = datasetVersionOf(history, versionOptions);
  const runs = history.runs;
  const first = runs[0];
  const latest = runs[runs.length - 1];
  const observation = {
    runCount: runs.length,
    firstObservedAt: first?.observedAt ?? null,
    latestObservedAt: latest?.observedAt ?? null,
  };
  const latestObservedAt = latest?.observedAt ?? 0;

  const cadence = options.observationCadence ?? 'monthly';
  const storeCaveats = storeLevelCaveats(history.capabilities, cadence);
  const { intervalDays } = SAMPLING[cadence];
  const seenPageKeys = new Set<string>();
  const products: ProductFileV1[] = [];
  for (const product of history.products) {
    if (!isSafeKey(product.pageKey) || !isSafeKey(product.externalProductId)) {
      throw new Error(`unsafe key for product ${product.externalProductId} (page key ${product.pageKey})`);
    }
    if (seenPageKeys.has(product.pageKey)) {
      throw new Error(`page key ${product.pageKey} maps to more than one product; the contract publishes one file per page key`);
    }
    seenPageKeys.add(product.pageKey);
    products.push(
      generateProductFile(product, {
        storeId: history.storeId,
        capabilities: history.capabilities,
        datasetVersion,
        generatedAt: options.generatedAt,
        observation,
        latestObservedAt,
        inventoryPointLimit: limit,
      }),
    );
  }
  products.sort((a, b) => (a.pageKey < b.pageKey ? -1 : a.pageKey > b.pageKey ? 1 : 0));

  const manifest: ManifestV1 = {
    contractVersion: CONTRACT_VERSION,
    storeId: history.storeId,
    datasetVersion,
    generatedAt: options.generatedAt,
    capabilities: history.capabilities,
    observation: {
      ...observation,
      latestCoverageId: latest?.coverageId ?? null,
      ...(intervalDays === undefined ? {} : { samplingIntervalDays: intervalDays }),
    },
    productCount: products.length,
    productPathTemplate: PRODUCT_PATH_TEMPLATE,
    versions: { contract: CONTRACT_VERSION, sqliteSchema: options.sqliteSchemaVersion, sourceSchema: options.sourceSchemaVersion },
    caveats: storeCaveats,
  };
  return { manifest, products };
}

interface ProductContext {
  storeId: string;
  capabilities: StoreCapabilities;
  datasetVersion: string;
  generatedAt: string;
  observation: ProductFileV1['observation'];
  latestObservedAt: number;
  inventoryPointLimit: number;
}

/**
 * What a cadence tells a reader about how far apart two observations are.
 * Older v1 clients reject unknown caveat keys but ignore optional fields, so a
 * daily store carries its interval in observation.samplingIntervalDays and no
 * caveat key (the client words it); weekly and monthly keep their older keys.
 * A stopped store claims no interval at all: one would tell a reader that a
 * change after the last observation would have been recorded.
 */
const SAMPLING: Readonly<Record<ObservationCadence, { caveat: CaveatKey | null; intervalDays?: number }>> = {
  daily: { caveat: null, intervalDays: 1 },
  weekly: { caveat: 'sampling_interval_weekly' },
  monthly: { caveat: 'sampling_interval' },
  stopped: { caveat: null },
};

function storeLevelCaveats(capabilities: StoreCapabilities, cadence: ObservationCadence): CaveatKey[] {
  const { caveat } = SAMPLING[cadence];
  const caveats: CaveatKey[] = ['observation_window', ...(caveat === null ? [] : [caveat]), 'absence_not_discontinued'];
  if (capabilities.supportsInventoryQuantity) {
    caveats.push(capabilities.inventoryQuantitySemantics === 'site_reported' ? 'site_reported_quantity' : 'quantity_semantics_unknown');
  }
  return caveats;
}

function presenceV1(series: readonly ChangePoint<boolean>[]): PresencePointV1[] {
  return series.map((p) => [p.t, p.state ? 1 : 0]);
}

/** Child presence is recorded only when the parent is present. Merge both
 * changes at a timestamp before emitting a transition, including on relist. */
function intersectPresence(parent: ChangePoint<boolean>[], child: ChangePoint<boolean>[]): ChangePoint<boolean>[] {
  if (parent.length === 1 && parent[0]!.state && parent[0]!.t <= (child[0]?.t ?? Infinity)) return child;
  const result: ChangePoint<boolean>[] = [];
  let i = 0, j = 0;
  let parentListed = false, childListed = false, listed = false;
  while (i < parent.length || j < child.length) {
    const t = Math.min(parent[i]?.t ?? Infinity, child[j]?.t ?? Infinity);
    if (parent[i]?.t === t) parentListed = parent[i++]!.state;
    if (child[j]?.t === t) childListed = child[j++]!.state;
    if (listed === (parentListed && childListed)) continue;
    listed = parentListed && childListed;
    result.push({ t, state: listed });
  }
  return result;
}

function priceValue(p: PricePoint): PriceValueV1 {
  return { state: p.state, minAmountMinor: p.minAmountMinor, maxAmountMinor: p.maxAmountMinor };
}

function segmentStats(basis: BasisHistory, presence: ChangePoint<boolean>[], latestObservedAt: number): SegmentStatsV1 {
  const stats = computeSegmentStats(basis.prices);
  if (stats === null) throw new Error(`price basis ${basis.priceBasisId} has no price points`);
  const window = (days: number) => windowStats(basis.prices, presence, latestObservedAt - days * DAY_MS, latestObservedAt);
  return {
    current: priceValue(stats.current),
    currentSinceAt: stats.currentSinceAt,
    previousDistinct: stats.previousDistinct === null ? null : priceValue(stats.previousDistinct),
    change: stats.change,
    observedMinMinor: stats.observedMinMinor,
    observedMaxMinor: stats.observedMaxMinor,
    segmentStartAt: stats.segmentStartAt,
    changePointCount: stats.changePointCount,
    windows: { d30: window(30), d90: window(90), d365: window(365) },
  };
}

/** Index of the segment the UI shows first, or -1. */
export function primarySegmentIndex(bases: readonly BasisHistory[], capabilities: StoreCapabilities, latestObservedAt: number): number {
  let best = -1;
  let bestScore: [number, number] | null = null;
  bases.forEach((b, i) => {
    if (b.basis.quoteKind !== capabilities.primaryQuote.quoteKind || b.basis.taxTreatment !== capabilities.primaryQuote.taxTreatment) return;
    const listedNow = (stateAt(b.presence, latestObservedAt) ?? false) ? 1 : 0;
    const lastListedAt = [...b.presence].reverse().find((p) => p.state)?.t ?? 0;
    const score: [number, number] = [listedNow, lastListedAt];
    if (bestScore === null || score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

function offerV1(offer: OfferHistory, productPresence: ProductHistory['presence'], ctx: ProductContext): OfferV1 {
  const primary = primarySegmentIndex(offer.bases, ctx.capabilities, ctx.latestObservedAt);
  const listed = intersectPresence(productPresence, offer.presence);
  const segments = offer.bases.map((b, i): SegmentV1 => {
    const presence = intersectPresence(listed, b.presence);
    return {
      basis: b.basis,
      primary: i === primary,
      presence: presenceV1(presence),
      points: b.prices.map((p) => [p.t, p.state.state, p.state.minAmountMinor, p.state.maxAmountMinor]),
      stats: segmentStats(b, presence, ctx.latestObservedAt),
    };
  });
  const inventoryTotal = offer.inventory.length;
  const kept = publishedInventory(offer, ctx.inventoryPointLimit);
  const semantics =
    [...offer.availability].reverse().find((a) => a.state.quantitySemantics !== 'unknown')?.state.quantitySemantics ??
    ctx.capabilities.inventoryQuantitySemantics;
  return {
    externalOfferId: offer.externalOfferId,
    offerKind: offer.offerKind,
    sku: offer.sku,
    variantName: offer.variantName,
    presence: presenceV1(offer.presence),
    segments,
    availability: offer.availability.map((a) => [a.t, a.state.state, a.state.purchasable, a.state.quantitySemantics, a.state.rawStatus]),
    inventory: {
      semantics,
      points: kept.map((p) => [p.t, p.state]),
      truncated: kept.length < inventoryTotal,
      totalPoints: inventoryTotal,
      ...(ctx.capabilities.inventoryQuantityCap === undefined || semantics !== 'site_reported'
        ? {}
        : { cappedAt: ctx.capabilities.inventoryQuantityCap }),
    },
  };
}

function generateProductFile(product: ProductHistory, ctx: ProductContext): ProductFileV1 {
  const lastMeta = product.metadata[product.metadata.length - 1];
  if (lastMeta === undefined) throw new Error(`product ${product.externalProductId} has no metadata`);
  const caveats: CaveatKey[] = [];
  if (product.metadata.some((m) => m.state.suspicious)) caveats.push('suspicious_identity');
  return {
    contractVersion: CONTRACT_VERSION,
    datasetVersion: ctx.datasetVersion,
    storeId: ctx.storeId,
    pageKey: product.pageKey,
    externalProductId: product.externalProductId,
    generatedAt: ctx.generatedAt,
    observation: ctx.observation,
    product: {
      firstSeenAt: product.firstSeenAt,
      lastSeenAt: product.lastSeenAt,
      listed: stateAt(product.presence, ctx.latestObservedAt) ?? false,
      aliases: product.aliases.map((a) => ({ kind: a.kind, value: a.value })),
      presence: presenceV1(product.presence),
      metadata: product.metadata.map((m) => ({
        t: m.t,
        name: m.state.name,
        modelNumber: m.state.modelNumber,
        category: m.state.category,
        canonicalUrl: m.state.canonicalUrl,
        suspicious: m.state.suspicious,
      })),
      current: {
        name: lastMeta.state.name,
        modelNumber: lastMeta.state.modelNumber,
        category: lastMeta.state.category,
        canonicalUrl: lastMeta.state.canonicalUrl,
      },
    },
    offers: product.offers.map((o) => offerV1(o, product.presence, ctx)),
    caveats,
  };
}
