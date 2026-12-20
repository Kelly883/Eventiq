/**
 * Inventory display helpers.
 *
 * Low-stock semantics match the backend (TicketInventory::is_low_stock and
 * the summary query): available must be > 0 and <= threshold. Sold out
 * (available === 0) is NOT low stock. The previous implementation read
 * `inventory.remaining <= threshold`, which counted sold-out tiers as low
 * stock, threw on null/undefined input, and read a field the API does not
 * send (detail rows carry totalAvailable, summary rows carry available).
 */

/**
 * @param {number} used Sold quantity.
 * @param {number} total Allocated quantity.
 * @returns {string} Rounded percentage, e.g. '42%'; '0%' for empty/invalid totals.
 */
export const formatUtilizationPercentage = (used, total) => {
  const allocated = Number(total);
  const sold = Number(used);
  if (!Number.isFinite(allocated) || allocated <= 0 || !Number.isFinite(sold) || sold <= 0) {
    return '0%';
  }
  return `${Math.round((sold / allocated) * 100)}%`;
};

/**
 * @param {number|{totalAvailable?: number, available?: number, remaining?: number}|null|undefined} inventoryOrAvailable
 *   Available count, or a summary/detail tier row carrying one.
 * @param {number} [threshold] Low-stock threshold (backend default 10).
 * @returns {boolean}
 */
export const calculateLowStock = (inventoryOrAvailable, threshold = 10) => {
  const available = typeof inventoryOrAvailable === 'number'
    ? inventoryOrAvailable
    : Number(
      inventoryOrAvailable?.totalAvailable
        ?? inventoryOrAvailable?.available
        ?? inventoryOrAvailable?.remaining,
    );
  const limit = Number(threshold);
  if (!Number.isFinite(available) || !Number.isFinite(limit)) return false;
  return available > 0 && available <= limit;
};

/**
 * @param {number} delta Signed quantity change.
 * @returns {string} e.g. '+20', '-5', '+0'; '0' for non-numeric input.
 */
export const formatQuantityDelta = (delta) => {
  const value = Number(delta);
  if (!Number.isFinite(value)) return '0';
  return value >= 0 ? `+${value}` : `${value}`;
};
