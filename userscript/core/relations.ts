import type { OfferV1, ProductFileV1, SegmentV1 } from '../../src/publisher/contract.ts';
import type { AvailabilityState } from '../../src/core/domain.ts';
import { isCurrentRecord, type LoadState } from './dataClient.ts';

/** Curated evidence, not a live similarity search. Store knowledge is injected. */
export interface RelationProduct {
  storeId: string;
  pageKey: string;
  name: string;
  modelNumber: string;
  url: string;
  observedAt: string;
  /** Exact known metadata spellings. Never strip revision/configuration suffixes. */
  expectedNames: readonly string[];
  expectedModels: readonly string[];
  /** Reviewed selling variant; an absent or changed variant never falls back. */
  offer?: { id: string; sku: string; name: string };
}

export interface ProductRelation {
  id: string;
  kind: 'same_product' | 'similar_product' | 'unresolved';
  reviewStatus: 'candidate' | 'verified' | 'needs_review';
  products: readonly [RelationProduct, RelationProduct];
  evidence: string;
  differences: readonly string[];
  missingEvidence: readonly string[];
  reviewedAt: string;
  /** Reviewed family distance, for stable closest-first display only; not identity confidence. */
  similarity?: { family: string; distance: number };
  evidenceUrls?: readonly string[];
  provenance: { method: 'catalog' | 'retailer-pages'; model: string | null; originalClassification: string | null; originalReason: string | null };
  /** Null means reference prices only, even when the underlying product is the same. */
  pricePolicy: null | {
    label: string;
    /** Labels allowed in each endpoint's published primary selling quote. Null requires explicit package evidence. */
    units: readonly [readonly (string | null)[], readonly (string | null)[]];
    offerIds: readonly [string, string];
    evidence: string;
    verifiedAt: string;
  };
}

export interface RelatedEntry {
  relation: ProductRelation;
  sourceIndex: 0 | 1;
  target: RelationProduct;
  state: LoadState | { kind: 'reference_only' };
}

/** Per shown variant, beyond the current product; all remaining relation links still render. */
export const MAX_RELATED_HISTORY_LOADS = 8;

/**
 * The ceiling of related loads one page view may start, over all variant selections. A product with many
 * variants must not turn variant clicks into an unbounded number of requests (ADR-0017, Issue #114).
 */
export const MAX_RELATED_HISTORY_LOADS_PER_PAGE = 24;

export const relationProductKey = (storeId: string, pageKey: string): string => JSON.stringify([storeId, pageKey]);

/** Where a page's reviewed relations come from. A host may hold the table in memory or ask for one page's share of it. */
export interface RelationSource {
  /** Resolves to the relations that have this product as an endpoint, in table order; an empty list when there is none. */
  relationsFor(storeId: string, pageKey: string): Promise<readonly ProductRelation[]>;
}

/** The whole table in memory, indexed on the first question (not at script start): O(R) once, then O(1 + matches) per page, not a catalogue cross join. */
export function inMemoryRelations(relations: readonly ProductRelation[]): RelationSource {
  let index: ReadonlyMap<string, readonly ProductRelation[]> | undefined;
  const build = (): ReadonlyMap<string, readonly ProductRelation[]> => {
    const built = new Map<string, ProductRelation[]>();
    for (const relation of relations) {
      // One entry per distinct product key: both endpoints on one page index the relation once, as relationsInShard does.
      for (const key of new Set(relation.products.map((product) => relationProductKey(product.storeId, product.pageKey)))) {
        const group = built.get(key) ?? [];
        group.push(relation);
        built.set(key, group);
      }
    }
    return built;
  };
  return {
    relationsFor: async (storeId, pageKey) => {
      index ??= build();
      return index.get(relationProductKey(storeId, pageKey)) ?? [];
    },
  };
}

export function relatedEntries(relations: readonly ProductRelation[], storeId: string, pageKey: string): RelatedEntry[] {
  const key = relationProductKey(storeId, pageKey);
  const rank = (r: ProductRelation): number => r.kind === 'same_product' ? r.reviewStatus === 'verified' ? 0 : 1 : r.kind === 'similar_product' ? 2 : 3;
  const ordered = [...relations].sort((a, b) => rank(a) - rank(b)
    || (a.similarity?.distance ?? a.differences.length) - (b.similarity?.distance ?? b.differences.length)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ordered.flatMap((relation): RelatedEntry[] => {
    const i = relation.products.findIndex((p) => relationProductKey(p.storeId, p.pageKey) === key);
    if (i !== 0 && i !== 1) return [];
    const target = relation.products[i === 0 ? 1 : 0];
    return [{ relation, sourceIndex: i, target, state: { kind: 'reference_only' } }];
  });
}

/** The offer on screen: the selected one when the product has it, else the current offer. */
export function shownOffer(product: ProductFileV1, selectedOfferId: string | undefined): OfferV1 | null {
  return product.offers.find((offer) => offer.externalOfferId === selectedOfferId) ?? currentOffer(product);
}

/** The rows that belong to the offer on screen: a row whose own side names no offer always does; one that names an offer only for the equal id and sku. */
export function entriesForOffer(entries: readonly RelatedEntry[], offer: OfferV1 | null): RelatedEntry[] {
  return entries.filter((entry) => {
    const named = entry.relation.products[entry.sourceIndex].offer;
    return !named || (named.id === offer?.externalOfferId && named.sku === offer.sku);
  });
}

/** Keys of the first MAX_RELATED_HISTORY_LOADS distinct targets of the shown rows, in their order. */
export function historyTargets(shown: readonly RelatedEntry[]): string[] {
  const keys = new Set<string>();
  for (const entry of shown) {
    if (keys.size >= MAX_RELATED_HISTORY_LOADS) break;
    keys.add(relationProductKey(entry.target.storeId, entry.target.pageKey));
  }
  return [...keys];
}

function normalized(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
}

/** A reviewed URL is not a timeless identity: metadata drift suspends automatic comparison. */
export function matchesRelationProduct(ref: RelationProduct, product: ProductFileV1): boolean {
  const current = product.product.current;
  return product.storeId === ref.storeId && product.pageKey === ref.pageKey
    && ref.expectedNames.some((name) => normalized(name) === normalized(current.name))
    && ref.expectedModels.some((model) => normalized(model) === normalized(current.modelNumber ?? ''))
    && !product.product.metadata.some((point) => point.suspicious)
    && (!ref.offer || product.offers.some(o => o.externalOfferId === ref.offer!.id && o.sku === ref.offer!.sku));
}

export function primaryQuote(product: ProductFileV1, ref?: RelationProduct): { offer: OfferV1; segment: SegmentV1 } | null {
  const offer = ref?.offer ? product.offers.find(o => o.externalOfferId === ref.offer!.id && o.sku === ref.offer!.sku) : currentOffer(product);
  const segment = offer?.segments.find((s) => s.primary) ?? offer?.segments[0];
  return offer && segment ? { offer, segment } : null;
}

function presentAtEnd(points: readonly [number, 0 | 1][]): boolean {
  return points[points.length - 1]?.[1] === 1;
}

/** A historical offer or basis can still be selected after its parent was last seen. */
export function listingStatus(product: ProductFileV1, offer: OfferV1 | null, segment?: SegmentV1): 'listed' | 'product_absent' | 'offer_absent' | 'segment_absent' {
  if (!product.product.listed) return 'product_absent';
  if (offer && !presentAtEnd(offer.presence)) return 'offer_absent';
  if (segment && !presentAtEnd(segment.presence)) return 'segment_absent';
  return 'listed';
}

/** Current offer first; for an unlisted product, the most recently listed offer. */
export function currentOffer(product: ProductFileV1): OfferV1 | null {
  const present = product.offers.filter((offer) => presentAtEnd(offer.presence));
  if (present.length > 0) return present[0] ?? null;
  return [...product.offers].sort((a, b) => {
    const lastPresent = (offer: OfferV1) => [...offer.presence].reverse().find((point) => point[1] === 1)?.[0] ?? Number.NEGATIVE_INFINITY;
    return lastPresent(b) - lastPresent(a) || a.externalOfferId.localeCompare(b.externalOfferId);
  })[0] ?? null;
}

/** Viewers read yen. A quote in another currency leaves out shipping, duties and tax, so it is never ranked against yen quotes. */
export const HOME_CURRENCY = 'JPY';

const STOCK_TIER: Record<AvailabilityState, number> = {
  in_stock: 0, low_stock: 0, restocking: 1, preparing: 1, checking: 1, unknown: 1, not_displayed: 1, out_of_stock: 2, discontinued: 2,
};
const UNLISTED_TIER = 3;

/** What ordering reads from a loaded row: currency, last observed stock, recorded price and observation time. Null until loaded. */
export function storePriceRank(entry: RelatedEntry): { currency: string | null; stockTier: number; amountMinor: number | null; observedAt: number } | null {
  if (entry.state.kind !== 'ready') return null;
  const product = entry.state.product;
  const quote = primaryQuote(product, entry.target);
  if (!quote) return { currency: null, stockTier: UNLISTED_TIER, amountMinor: null, observedAt: product.product.lastSeenAt };
  const last = quote.offer.availability[quote.offer.availability.length - 1];
  const listed = listingStatus(product, quote.offer, quote.segment) === 'listed';
  return {
    currency: quote.segment.basis.currency,
    stockTier: !listed || !isCurrentRecord(entry.state) ? UNLISTED_TIER : last ? STOCK_TIER[last[1]] : STOCK_TIER.unknown,
    amountMinor: quote.segment.stats.current.minAmountMinor,
    observedAt: listed ? product.product.lastSeenAt : quote.segment.stats.currentSinceAt,
  };
}

/**
 * Same-product rows: home-currency quotes first, then in stock → restocking or unknown → out of stock → unlisted or historical,
 * then the lower recorded price, then the newer observation. Rows without loaded data keep their order at the end.
 * This orders recorded observations; it never claims a current or cheapest price.
 */
export function orderStorePrices(entries: readonly RelatedEntry[]): RelatedEntry[] {
  const key = (entry: RelatedEntry): readonly number[] => {
    const rank = storePriceRank(entry);
    if (!rank) return [3];
    const group = rank.currency === null ? 2 : rank.currency === HOME_CURRENCY ? 0 : 1;
    return [group, rank.stockTier, rank.amountMinor ?? Number.POSITIVE_INFINITY, -rank.observedAt];
  };
  const keyed = entries.map((entry, index) => ({ entry, index, key: key(entry) }));
  keyed.sort((a, b) => {
    for (let i = 0; i < Math.max(a.key.length, b.key.length); i++) {
      const d = (a.key[i] ?? 0) - (b.key[i] ?? 0);
      if (d !== 0) return d;
    }
    return a.index - b.index;
  });
  return keyed.map((k) => k.entry);
}

/**
 * Relation ids whose approved comparison shows the lowest recorded price among the comparable in-stock rows,
 * the viewed store included: empty when the viewed store is cheaper or nothing is comparable.
 */
export function cheapestComparable(current: ProductFileV1, segment: SegmentV1, entries: readonly RelatedEntry[]): ReadonlySet<string> {
  const candidates = entries.flatMap((entry) => {
    const eligibility = comparisonEligibility(current, segment, entry);
    return eligibility.comparable && eligibility.differenceMinor !== null && storePriceRank(entry)?.stockTier === 0
      ? [{ id: entry.relation.id, difference: eligibility.differenceMinor }] : [];
  });
  const lowest = Math.min(...candidates.map((c) => c.difference));
  return new Set(lowest <= 0 ? candidates.filter((c) => c.difference === lowest).map((c) => c.id) : []);
}

export type ComparisonEligibility ={ comparable: false; reason: string } | { comparable: true; other: SegmentV1; label: string; differenceMinor: number | null };

/** Fail closed for arithmetic/overlays; links and labelled reference prices still work. */
export function comparisonEligibility(current: ProductFileV1, segment: SegmentV1, entry: RelatedEntry): ComparisonEligibility {
  const reject = (reason: string): ComparisonEligibility => ({ comparable: false, reason });
  const { relation, sourceIndex, state } = entry;
  if (relation.kind !== 'same_product') return reject(relation.kind === 'similar_product' ? '類似商品・互換性は未確認' : '商品同一性を要確認');
  if (relation.reviewStatus !== 'verified') return reject('同一商品候補・照合未確定');
  if (state.kind !== 'ready') return reject(state.kind === 'loading' ? '他店の記録を読み込み中' : '他店の価格記録を取得できません');
  if (!isCurrentRecord(state)) return reject('他店の観測状況により比較対象外');
  if (!matchesRelationProduct(relation.products[sourceIndex], current) || !matchesRelationProduct(entry.target, state.product)) return reject('登録時から商品情報が変わったため再確認が必要');
  if (relation.pricePolicy === null) return reject('販売単位・付属品等の比較条件が未確認');
  const otherProduct = state.product;
  const own = primaryQuote(current, relation.products[sourceIndex]);
  const other = primaryQuote(otherProduct, entry.target);
  const currentOffers = current.offers.filter((offer) => presentAtEnd(offer.presence));
  const otherCurrentOffers = otherProduct.offers.filter((offer) => presentAtEnd(offer.presence));
  if (currentOffers.length !== 1 || otherCurrentOffers.length !== 1 || !own || !other || own.segment !== segment) return reject('バリエーション・価格の種類が異なるため参考表示');
  if (listingStatus(current, own.offer, segment) !== 'listed' || listingStatus(otherProduct, other.offer, other.segment) !== 'listed') {
    return reject('観測時に掲載されていない価格です');
  }
  const basis = segment.basis;
  const targetBasis = other.segment.basis;
  const policy = relation.pricePolicy;
  if (own.offer.externalOfferId !== policy.offerIds[sourceIndex] || other.offer.externalOfferId !== policy.offerIds[sourceIndex === 0 ? 1 : 0]) return reject('販売バリエーションが確認時から変わっています');
  if (basis.currency !== targetBasis.currency || basis.taxTreatment !== 'tax_included' || targetBasis.taxTreatment !== 'tax_included'
    || basis.quoteKind !== 'selling' || targetBasis.quoteKind !== 'selling'
    || !policy.units[sourceIndex].includes(basis.unitLabel) || !policy.units[sourceIndex === 0 ? 1 : 0].includes(targetBasis.unitLabel)) return reject('通貨・税・販売単位が確認済み条件と一致しません');
  // Periodic reviews are required even if the listing silently kept its name.
  const verifiedAt = Date.parse(policy.verifiedAt);
  const newestObservation = Math.max(current.observation.latestObservedAt ?? Infinity, otherProduct.observation.latestObservedAt ?? Infinity);
  if (!Number.isFinite(verifiedAt) || newestObservation > verifiedAt + 90 * 86_400_000) return reject('販売条件の確認期限を過ぎたため参考表示');
  const a = segment.stats.current;
  const b = other.segment.stats.current;
  return {
    comparable: true, other: other.segment, label: policy.label,
    differenceMinor: a.state === 'exact' && b.state === 'exact' && a.minAmountMinor !== null && b.minAmountMinor !== null ? b.minAmountMinor - a.minAmountMinor : null,
  };
}
