import type { StoreCapabilities } from '../core/capabilities.ts';
import type { PriceQuote } from '../core/domain.ts';
import { sanityPrice, type PreviousSnapshotSummary } from '../core/sanity.ts';
import type { Db } from './connection.ts';
import { readStoreCapabilities } from './read.ts';

type SummaryRow = { externalProductId: string } & (PriceQuote | { state: null });

/**
 * Reconstructs, from the history tables, what `summarizeForSanity` would have
 * produced for the most recently *observed* run of a store: the products
 * present at that time and their primary price key. Used to compare a new
 * snapshot against the previous accepted one without keeping raw snapshots.
 *
 * At the latest run, last_seen_at identifies exactly the listed products.
 * Use the presence and price indexes to read just the latest values for
 * the first listed offer. Keep its active bases together for the same quote
 * policy as the incoming snapshot. No inventory or metadata is needed.
 */
export function latestSnapshotSummary(db: Db, storeId: string, capabilities?: StoreCapabilities): PreviousSnapshotSummary | null {
  const latest = db.prepare(
    'SELECT observed_at, observed_at_iso, coverage_id FROM crawl_runs WHERE store_id = ? ORDER BY observed_at DESC LIMIT 1',
  ).get(storeId) as { observed_at: number; observed_at_iso: string; coverage_id: string } | undefined;
  if (latest === undefined) return null;
  const policy = capabilities ?? readStoreCapabilities(db, storeId);
  const rows = db.prepare(`
    SELECT p.external_product_id AS externalProductId,
           b.quote_kind AS quoteKind, b.tax_treatment AS taxTreatment, b.currency, b.unit_label AS unitLabel,
           e.state, e.min_amount_minor AS minAmountMinor, e.max_amount_minor AS maxAmountMinor
    FROM products p
    LEFT JOIN offers o ON o.offer_id = (
      SELECT candidate.offer_id FROM offers candidate
      WHERE candidate.product_id = p.product_id
        AND (SELECT present FROM presence_events
             WHERE entity_kind = 'offer' AND entity_id = candidate.offer_id AND observed_at <= p.last_seen_at
             ORDER BY observed_at DESC LIMIT 1) = 1
      ORDER BY candidate.external_offer_id LIMIT 1
    )
    LEFT JOIN price_bases b ON b.offer_id = o.offer_id
      AND (SELECT present FROM presence_events
           WHERE entity_kind = 'price_basis' AND entity_id = b.price_basis_id AND observed_at <= p.last_seen_at
           ORDER BY observed_at DESC LIMIT 1) = 1
    LEFT JOIN price_events e ON e.price_basis_id = b.price_basis_id
      AND e.observed_at = (SELECT MAX(observed_at) FROM price_events
                           WHERE price_basis_id = b.price_basis_id AND observed_at <= p.last_seen_at)
    WHERE p.store_id = ? AND p.last_seen_at = ?
    ORDER BY p.external_product_id
  `).iterate(storeId, latest.observed_at) as unknown as Iterable<SummaryRow>;

  // Rebuild the basis from its fields. The stored basis_key contains NULs
  // and SQLite text returned by some drivers stops at the first separator.
  const map = new Map<string, string>();
  let itemCount = 0;
  let productId: string | undefined;
  const quotes: PriceQuote[] = [];
  function finishProduct(): void {
    if (productId === undefined) return;
    const price = sanityPrice(quotes, policy);
    if (price) map.set(productId, price.key);
    quotes.length = 0;
  }
  for (const row of rows) {
    if (productId !== row.externalProductId) {
      finishProduct();
      productId = row.externalProductId;
      itemCount += 1;
    }
    if (row.state !== null) quotes.push(row);
  }
  finishProduct();
  return { observedAt: latest.observed_at_iso, coverageId: latest.coverage_id, itemCount, primaryPriceByProduct: map };
}
