import { createHash } from 'node:crypto';

/** Offline identity evidence only. Prices, stock and selling SKUs are not identity codes. */
export interface Listing {
  storeId: string; pageKey: string; name: string; modelNumber: string; url: string;
  manufacturer: string; manufacturerProductName: string; manufacturerProductCode: string; productCode: string; sku: string; codes: string[];
  expectedModels: string[]; observedAt: string;
  variants?: { offerId: string; sku: string; name: string }[];
  vendor?: string;
}
/**
 * One complete snapshot file. A listing belongs to the source with its storeId and observedAt.
 * A store's first source is its pinned catalogue; a later `supplement` adds only listings absent from earlier
 * sources plus rows the operator named explicitly, so reviewed rows keep their fingerprints.
 */
export interface Source {
  storeId: string; file: string; sha256: string; observedAt: string;
  /** Rows taken from the file (all of them for a pinned catalogue). */
  count: number;
  supplement?: { snapshotCount: number };
  /** Keys of this source's rows that a later supplement replaced after explicit review. */
  retired?: string[];
}
export interface Catalog {
  schemaVersion: 1;
  sources: Source[];
  listings: Listing[];
}
/**
 * `derived`: found only through keys read from the listings' own fields (forms of a code, or a reference to another
 * shop's page) or reviewed aliases, not their stored codes.
 * `fingerprint` covers both listings and, for a derived pair, the keys that found it: a review cites them, so changing
 * an alias or a derivation rule forces a new review even when the same two rows still pair.
 */
export interface Candidate { id: string; products: [Listing, Listing]; codes: string[]; fingerprint: string; derived?: true }
/**
 * Extra identity codes for one listing that its own model field does not carry, found by reading its name.
 * They only add candidates; the pair is still reviewed. Bound to the listing's fingerprint like a family member.
 */
export interface Alias { key: string; fingerprint: string; codes: string[]; evidence: string; reviewedAt: string }
/** Keys besides a listing's stored `codes` (derived from its fields, or aliases). */
export type ExtraKeys = (p: Listing) => readonly string[];
export interface Review {
  id: string; fingerprint: string; decision: 'same_product' | 'unresolved' | 'rejected';
  evidence: string; differences: string[]; missingEvidence: string[]; reviewedAt: string;
  offerIds?: [string | null, string | null];
  reviewerModel?: string;
  detailEvidence?: { url: string; sourceFile: string; sha256: string; finding: string };
}
export interface Family {
  id: string; label: string; purpose: string; reviewedAt: string;
  sources: string[];
  /** Each listing is explicitly reviewed. A name regex never enrols accessories. A listing with store variants names one by offerId. */
  members: { key: string; fingerprint: string; variant: string; features: Record<string, string>; offerId?: string }[];
}
/**
 * A similar-product lead (ADR-0018 0.6.6) reviewed and kept out of every family: `different` products, or an
 * `identity` question (perhaps the same product) that only aliases and reviews can settle. Bound to both listings like
 * a candidate; `products` follow catalogue store order.
 */
export interface Dismissal { products: [string, string]; fingerprint: string; decision: 'different' | 'identity'; evidence: string; reviewedAt: string; reviewerModel: string }
export const normalizeCode = (value: string): string => value.normalize('NFKC').trim().toUpperCase().replace(/\s+/g, '');
export const listingKey = (p: Pick<Listing, 'storeId' | 'pageKey'>): string => `${p.storeId}/${p.pageKey}`;
/** A listing's own page as a discovery key (`AKIZUKI/104326`, `SWITCH-SCIENCE/1216`). Never a maker code, so it cannot meet one. */
export const pageReference = (p: Pick<Listing, 'storeId' | 'pageKey'>): string => normalizeCode(listingKey(p));
export const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
export const fingerprint = (p: Listing): string => hash(JSON.stringify(p));
export const pairId = (a: Listing, b: Listing): string => a.storeId === 'akizuki' && b.storeId === 'switch-science'
  ? `a${a.pageKey}-s${b.pageKey}` : JSON.stringify([a.storeId, a.pageKey, b.storeId, b.pageKey]);
export const usefulCode = (code: string): boolean => code.length >= 4 && /\d/.test(code);

/**
 * O(N + K) lookup per tier plus O(R log R) output ordering. Never an N x M cross join. `tiers` are extra keys in
 * order of strength; each tier searches with the stored codes and every earlier tier.
 */
export function discover(left: readonly Listing[], right: readonly Listing[], ...tiers: ExtraKeys[]): Candidate[] {
  return discoverGroups([left, right], tiers);
}

/**
 * The manufacturer a listing claims. Switch Science's older rows give the shop itself for products it only resells
 * (`M5STACK-K033`, `SEEED-…`), which says nothing about the maker.
 */
const makerClaim = (p: Listing): string => p.storeId === 'switch-science' && p.manufacturer === 'スイッチサイエンス' ? '' : p.manufacturer;
/** Missing manufacturer is reviewable; contradictory known makers are not. */
export const compatibleMakers = (p: Listing, q: Listing): boolean => !makerClaim(p) || !makerClaim(q) || normalizeCode(makerClaim(p)) === normalizeCode(makerClaim(q));

interface DiscoveryRow {
  listing: Listing;
  keys: Set<string>;
  digest?: string;
}

/**
 * Walk the groups backwards so each row probes the later stores in its own
 * key order. That is the original left-hand evidence order, even if the
 * other listing has the same codes in reverse. All caches are per call.
 */
function discoverGroups(groups: readonly (readonly Listing[])[], tiers: readonly ExtraKeys[]): Candidate[] {
  const rows = groups.map(group => group.map((listing): DiscoveryRow => ({
    listing, keys: new Set(listing.codes.filter(usefulCode)),
  })));
  const digest = (row: DiscoveryRow) => row.digest ??= fingerprint(row.listing);
  const candidates = new Map<string, Candidate>();
  for (const tier of [undefined, ...tiers]) {
    const index = new Map<string, DiscoveryRow[]>();
    const added = new Map<string, Candidate>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const group = rows[i]!;
      for (const left of group) {
        const p = left.listing;
        if (tier) for (const code of tier(p)) if (usefulCode(code)) left.keys.add(code);
        for (const code of left.keys) for (const right of index.get(code) ?? []) {
          const q = right.listing;
          if (p.storeId === q.storeId || !compatibleMakers(p, q)) continue;
          const id = pairId(p, q);
          if (candidates.has(id)) continue; // A stronger tier already supplied all the evidence for this pair.
          const existing = added.get(id);
          if (existing) existing.codes.push(code);
          else added.set(id, { id, products: [p, q], codes: [code], fingerprint: hash(digest(left) + digest(right)) });
        }
      }
      // Index a store only after all its rows have probed the other stores.
      if (i > 0) for (const row of group) for (const code of row.keys) {
        const block = index.get(code);
        if (block) block.push(row);
        else index.set(code, [row]);
      }
    }
    for (const candidate of added.values()) {
      if (tier) {
        candidate.derived = true;
        candidate.fingerprint = hash(candidate.fingerprint + JSON.stringify([...candidate.codes].sort()));
      }
      candidates.set(candidate.id, candidate);
    }
  }
  return [...candidates.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Stores in first-source order; pair orientation follows it. */
export const catalogStores = (catalog: Pick<Catalog, 'sources'>): string[] => [...new Set(catalog.sources.map(source => source.storeId))];
const sourceKey = (storeId: string, observedAt: string): string => `${storeId}\n${observedAt}`;

export function assertCatalog(catalog: Catalog): void {
  if (catalog.schemaVersion !== 1 || catalogStores(catalog).length < 2) throw new Error('unsupported mapping catalogue');
  const sources = new Map<string, Source>();
  const latest = new Map<string, number>();
  for (const source of catalog.sources) {
    const key = sourceKey(source.storeId, source.observedAt);
    const at = Date.parse(source.observedAt);
    if (sources.has(key) || !source.storeId || !source.file || !/^[a-f0-9]{64}$/.test(source.sha256)
      || !Number.isFinite(at) || !Number.isSafeInteger(source.count) || source.count < 1) throw new Error('invalid/duplicate source');
    // A supplement follows an earlier, older source of the same store; a pinned catalogue comes first.
    if (Boolean(source.supplement) !== latest.has(source.storeId) || (latest.has(source.storeId) && at <= latest.get(source.storeId)!)
      || (source.supplement && (!Number.isSafeInteger(source.supplement.snapshotCount) || source.supplement.snapshotCount < source.count))) throw new Error(`invalid supplement order ${source.storeId}`);
    sources.set(key, source); latest.set(source.storeId, at);
  }
  const seen = new Map<string, Listing>();
  const attributed = new Map<string, number>();
  for (const p of catalog.listings) {
    const key = listingKey(p);
    const source = sources.get(sourceKey(p.storeId, p.observedAt));
    if (!source) throw new Error(`unknown source ${key}`);
    if (seen.has(key) || !p.name || !p.pageKey || !Number.isFinite(Date.parse(p.observedAt))) throw new Error(`invalid/duplicate listing ${key}`);
    seen.set(key, p);
    attributed.set(sourceKey(p.storeId, p.observedAt), (attributed.get(sourceKey(p.storeId, p.observedAt)) ?? 0) + 1);
    if (p.variants && (!p.variants.length || new Set(p.variants.map(v => v.offerId)).size !== p.variants.length
      || p.variants.some(v => !v.offerId || !v.name))) throw new Error(`invalid variants ${key}`);
    const url = new URL(p.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`unsafe listing ${key}`);
  }
  for (const [key, source] of sources) {
    const retired = source.retired ?? [];
    // A retired row was replaced by a later source of the same store, never deleted.
    if (new Set(retired).size !== retired.length || retired.some(k => {
      const row = seen.get(k);
      return !row || row.storeId !== source.storeId || !(Date.parse(row.observedAt) > Date.parse(source.observedAt));
    })) throw new Error(`invalid retired rows ${source.storeId}`);
    if ((attributed.get(key) ?? 0) + retired.length !== source.count) throw new Error(`incomplete source ${source.storeId}`);
  }
}

/** Group once in first-source order, including any later supplements in their original store. */
export function discoverCatalog(catalog: Catalog, ...tiers: ExtraKeys[]): Candidate[] {
  const groups = new Map<string, Listing[]>(catalogStores(catalog).map(id => [id, []]));
  for (const p of catalog.listings) groups.get(p.storeId)?.push(p);
  return discoverGroups([...groups.values()], tiers);
}
