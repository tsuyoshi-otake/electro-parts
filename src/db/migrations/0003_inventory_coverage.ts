/**
 * Exceptions to the rule that a listed offer's inventory was read. The JSON
 * array contains internal offer IDs, which remain stable across VACUUM.
 * NULL on earlier runs means their coverage is unknown. Existing change
 * points remain valid, but a listing alone cannot confirm a repeated count.
 */
export const MIGRATION_0003_INVENTORY_COVERAGE = `
ALTER TABLE crawl_runs ADD COLUMN inventory_skipped_json TEXT;
`;
