/**
 * Time of the last compacted change point in each UTC day. Older rollups
 * have already lost the individual samples. Leave their timestamp NULL:
 * neither the day's last crawl nor the retained carry-in identifies it.
 */
export const MIGRATION_0004_INVENTORY_ROLLUP_TIME = `
ALTER TABLE inventory_rollups ADD COLUMN last_observed_at INTEGER;
`;
