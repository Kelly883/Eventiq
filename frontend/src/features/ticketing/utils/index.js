import {
  isEarlyBirdActiveForTier,
  getEffectivePriceForTier,
  isAvailableForTier,
  getRemainingQuantity as remainingQuantityForTier,
  validateSalesWindowDates,
} from '../../../lib/dateUtils';

export { validateSalesWindowDates };

export function isEarlyBirdActive(tier, now = new Date()) {
  return isEarlyBirdActiveForTier(tier, now);
}

export function getEffectivePrice(tier, now = new Date()) {
  return getEffectivePriceForTier(tier, now);
}

export function isAvailable(tier, now = new Date()) {
  return isAvailableForTier(tier, now);
}

export function getRemainingQuantity(tier) {
  return remainingQuantityForTier(tier);
}

/** Currency-aware price formatting; defaults to NGN (platform base). */
export function formatPrice(price, currency = 'NGN') {
  const amount = Number(price);
  if (!Number.isFinite(amount)) return '—';
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString('en-NG')}`;
  }
}

/** Tier comparison: effective price ascending, then tier_order, then name. */
export function compareTiers(a, b, now = new Date()) {
  const priceDiff = getEffectivePrice(a, now) - getEffectivePrice(b, now);
  if (priceDiff !== 0) return priceDiff;
  const orderDiff = (a.tier_order ?? 0) - (b.tier_order ?? 0);
  if (orderDiff !== 0) return orderDiff;
  return String(a.name ?? '').localeCompare(String(b.name ?? ''));
}

export function sortTiersByPrice(tiers, now = new Date()) {
  return [...tiers].sort((a, b) => compareTiers(a, b, now));
}
