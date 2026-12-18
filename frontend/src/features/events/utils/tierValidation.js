/**
 * Ticket-tier price/quantity validation shared by event create/edit.
 *
 * Free tiers are NOT supported end to end: ticketing requires price gt:0
 * (UpdateTicketTiersRequest) and checkout has no zero-total path (a ₦0
 * order would be sent to the payment gateway / saved-method charge).
 * Store/UpdateEventRequest enforce the same gt:0 rule server-side, so a
 * blank or 0 price must fail here with a clear message instead of being
 * coerced to 0 and creating an unsellable free tier.
 */
export const TIER_PRICE_ERROR =
  'Price must be greater than 0 — free tiers are not supported';
export const TIER_QUANTITY_ERROR = 'Quantity must be greater than 0';

export function tierPriceError(price) {
  if (price === '' || price == null) return TIER_PRICE_ERROR;
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return TIER_PRICE_ERROR;
  return null;
}

/**
 * Quantity error for one tier, or null.
 * - New tier: quantity is required and must be > 0 (initial stock).
 * - Existing tier (edit page): blank means "keep current stock" — the
 *   payload omits quantity and the backend preserves it — so blank is
 *   valid; an explicit 0/negative, or below the already-sold count, is not.
 */
export function tierQuantityError(tier) {
  const quantity = tier?.quantity;
  if (quantity === '' || quantity == null) {
    return tier?.id ? null : TIER_QUANTITY_ERROR;
  }
  const value = Number(quantity);
  if (!Number.isFinite(value) || value <= 0) return TIER_QUANTITY_ERROR;
  const sold = Number(tier?.sold_count ?? 0);
  if (sold > 0 && value < sold) {
    return `Quantity cannot be less than ${sold} already sold`;
  }
  return null;
}

/** Field errors keyed tierName-<i>/tierPrice-<i>/tierQuantity-<i>. */
export function validateEventTiers(tiers) {
  const errors = {};
  (tiers || []).forEach((tier, i) => {
    if (!tier.name?.trim()) errors[`tierName-${i}`] = 'Tier name required';
    const priceError = tierPriceError(tier.price);
    if (priceError) errors[`tierPrice-${i}`] = priceError;
    const quantityError = tierQuantityError(tier);
    if (quantityError) errors[`tierQuantity-${i}`] = quantityError;
  });
  return errors;
}
