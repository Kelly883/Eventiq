import React from 'react';
import { formatPrice, isEarlyBirdActive } from '../utils';

/**
 * Early-bird badge. Renders only when early bird is genuinely active per
 * the backend contract (price set, below regular price, end date in the
 * future) — or, with explicit price props and no end date, when the
 * discount is real. Shows the discounted price and % off.
 */
const EarlyBirdBadge = ({ tier, regularPrice, earlyBirdPrice, earlyBirdEndDate, currency, currencySymbol, loading = false, now }) => {
  if (loading) {
    return <span className="early-bird-badge early-bird-badge--loading" aria-hidden="true">…</span>;
  }
  const regular = Number(regularPrice ?? tier?.price);
  const early = Number(earlyBirdPrice ?? tier?.early_bird_price ?? tier?.earlyBirdPrice);
  if (!Number.isFinite(regular) || !Number.isFinite(early) || regular <= 0 || early <= 0 || early >= regular) {
    return null;
  }
  const endDate = earlyBirdEndDate ?? tier?.early_bird_end_date ?? tier?.earlyBirdEndDate;
  const active = tier && endDate
    ? isEarlyBirdActive({ ...tier, early_bird_price: early, early_bird_end_date: endDate }, now)
    : !endDate || (now ? new Date(now) : new Date()) < new Date(endDate);
  if (!active) return null;
  const percent = Math.round((1 - early / regular) * 100);
  const priceLabel = currencySymbol
    ? `${currencySymbol}${early.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : formatPrice(early, currency || tier?.currency || 'NGN');
  return (
    <span className="early-bird-badge" aria-label={`Early bird price ${priceLabel}, ${percent}% off`}>
      Early Bird: {priceLabel} ({percent}% off)
    </span>
  );
};
export default EarlyBirdBadge;
