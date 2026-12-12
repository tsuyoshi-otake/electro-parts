import type { StoreCapabilities } from './capabilities.ts';
import type { NormalizedProduct, NormalizedSnapshot, PriceQuote } from './domain.ts';
import { basisKey, pricePointKey } from './price.ts';
import type { ValidationResult } from './validation.ts';

/**
 * Store-neutral sanity checks that compare a validated snapshot against the
 * previous accepted snapshot of the same store. They exist because a crawl can
 * report `complete: true` and still be wrong (parser drift, partial catalog).
 * Any breach quarantines the snapshot; thresholds are configurable.
 */
export interface SanityThresholds {
  /** Quarantine when item count drops by more than this ratio (0.2 = 20 %). */
  maxItemCountDropRatio: number;
  /** Quarantine when more than this ratio of previously seen products vanished. */
  maxMissingProductRatio: number;
  /** Quarantine when more than this ratio of common products changed primary price. */
  maxPriceChangeRatio: number;
  /** Quarantine when more than this ratio of products have an unavailable primary price. */
  maxUnavailablePriceRatio: number;
}

export const DEFAULT_SANITY_THRESHOLDS: SanityThresholds = {
  maxItemCountDropRatio: 0.2,
  maxMissingProductRatio: 0.2,
  maxPriceChangeRatio: 0.3,
  maxUnavailablePriceRatio: 0.5,
};

/** What the sanity check needs to know about the previous accepted snapshot. */
export interface PreviousSnapshotSummary {
  observedAt: string;
  coverageId: string;
  itemCount: number;
  /** externalProductId -> primary price key (basis + point) of the primary offer/basis */
  primaryPriceByProduct: Map<string, string>;
}

/**
 * Both snapshot and DB summaries select from the first listed offer by external id.
 * Match the published quote policy first, then prefer a selling price over a
 * reference price. Basis order breaks ties independently of the input order.
 * An unavailable primary quote must not be masked by an available reference.
 */
export function sanityPrice(quotes: readonly PriceQuote[], capabilities?: StoreCapabilities): { key: string; unavailable: boolean } | undefined {
  const primary = capabilities?.primaryQuote;
  let chosen: PriceQuote | undefined;
  let chosenBasis = '';
  let best = Infinity;
  for (const quote of quotes) {
    const matches = primary !== undefined && quote.quoteKind === primary.quoteKind && quote.taxTreatment === primary.taxTreatment;
    const rank = matches ? 0 : quote.quoteKind === 'selling' ? 1 : 2;
    if (rank > best) continue;
    const basis = basisKey(quote);
    if (rank === best && basis >= chosenBasis) continue;
    chosen = quote;
    chosenBasis = basis;
    best = rank;
  }
  return chosen && { key: `${chosenBasis}|${pricePointKey(chosen)}`, unavailable: chosen.state === 'unavailable' };
}

function productPrice(product: NormalizedProduct, capabilities?: StoreCapabilities) {
  let first = product.offers[0];
  for (const offer of product.offers) {
    if (!first || offer.externalOfferId < first.externalOfferId) first = offer;
  }
  return sanityPrice(first?.priceQuotes ?? [], capabilities);
}

export function summarizeForSanity(snapshot: NormalizedSnapshot, capabilities?: StoreCapabilities): PreviousSnapshotSummary {
  const map = new Map<string, string>();
  for (const p of snapshot.products) {
    const price = productPrice(p, capabilities);
    if (price) map.set(p.externalProductId, price.key);
  }
  return {
    observedAt: snapshot.observedAt,
    coverageId: snapshot.coverageId,
    itemCount: snapshot.products.length,
    primaryPriceByProduct: map,
  };
}

export function sanityCheck(
  current: NormalizedSnapshot,
  previous: PreviousSnapshotSummary | null,
  thresholds: SanityThresholds = DEFAULT_SANITY_THRESHOLDS,
  capabilities?: StoreCapabilities,
): ValidationResult {
  const result: ValidationResult = { errors: [], warnings: [], metrics: {} };
  const currentCount = current.products.length;
  result.metrics['itemCount'] = currentCount;

  let unavailable = 0;
  let common = 0;
  let changed = 0;
  for (const p of current.products) {
    const price = productPrice(p, capabilities);
    if (!price || price.unavailable) unavailable += 1;
    const previousKey = previous?.primaryPriceByProduct.get(p.externalProductId);
    if (previousKey !== undefined) {
      common += 1;
      if (price?.key !== previousKey) changed += 1;
    }
  }
  result.metrics['unavailablePriceCount'] = unavailable;
  if (currentCount > 0 && unavailable / currentCount > thresholds.maxUnavailablePriceRatio) {
    result.errors.push({
      code: 'sanity.unavailable_price_ratio',
      message: `${unavailable}/${currentCount} products have no usable price`,
    });
  }

  if (previous === null) return result;

  if (previous.coverageId !== current.coverageId) {
    result.warnings.push({
      code: 'sanity.coverage_changed',
      message: `coverage changed from ${previous.coverageId} to ${current.coverageId}; missing-product statistics are not comparable`,
    });
    return result;
  }

  if (previous.itemCount > 0) {
    const drop = (previous.itemCount - currentCount) / previous.itemCount;
    result.metrics['itemCountDropRatio'] = round4(drop);
    if (drop > thresholds.maxItemCountDropRatio) {
      result.errors.push({
        code: 'sanity.item_count_drop',
        message: `item count dropped from ${previous.itemCount} to ${currentCount} (${pct(drop)})`,
      });
    }
  }

  // Normalized snapshots have one row per external product id.
  const missing = previous.primaryPriceByProduct.size - common;
  const added = currentCount - common;
  result.metrics['missingProducts'] = missing;
  result.metrics['newProducts'] = added;
  result.metrics['commonProducts'] = common;
  result.metrics['primaryPriceChanges'] = changed;

  if (previous.itemCount > 0) {
    const missingRatio = missing / previous.itemCount;
    result.metrics['missingProductRatio'] = round4(missingRatio);
    if (missingRatio > thresholds.maxMissingProductRatio) {
      result.errors.push({
        code: 'sanity.missing_product_ratio',
        message: `${missing}/${previous.itemCount} previously seen products are missing (${pct(missingRatio)})`,
      });
    }
  }
  if (common > 0) {
    const changeRatio = changed / common;
    result.metrics['priceChangeRatio'] = round4(changeRatio);
    if (changeRatio > thresholds.maxPriceChangeRatio) {
      result.errors.push({
        code: 'sanity.price_change_ratio',
        message: `${changed}/${common} common products changed price (${pct(changeRatio)})`,
      });
    }
  }
  return result;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}
