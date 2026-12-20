import React from 'react';
import { formatPrice, getEffectivePrice, isEarlyBirdActive, sortTiersByPrice } from '../utils';
import EarlyBirdBadge from './EarlyBirdBadge.jsx';

const normalize = (t) => ({
  ...t,
  price: Number(t.price),
  early_bird_price: t.early_bird_price ?? (t.earlyBirdPrice != null ? Number(t.earlyBirdPrice) : null),
  early_bird_end_date: t.early_bird_end_date ?? t.earlyBirdEndDate ?? null,
});

/**
 * Side-by-side tier comparison sorted by effective price; the cheapest
 * available tier is marked Best value. Currencies are shown per tier and
 * never compared across currencies for the badge when they differ.
 */
const PricingComparison = ({ tiers = [], loading = false, error = null, onSelect, now }) => {
  if (loading) {
    return <div className="pricing-comparison" role="status" aria-label="Loading pricing comparison">Loading…</div>;
  }
  if (error) {
    return <div className="pricing-comparison" role="alert">{typeof error === 'string' ? error : 'Could not load pricing.'}</div>;
  }
  const normalized = tiers.map(normalize).filter((t) => Number.isFinite(t.price));
  if (!normalized.length) {
    return <div className="pricing-comparison"><p>No ticket tiers available.</p></div>;
  }
  const sorted = sortTiersByPrice(normalized, now);
  const currencies = new Set(sorted.map((t) => t.currency || 'NGN'));
  const bestId = currencies.size === 1 ? sorted[0].id ?? sorted[0].name : null;
  return (
    <div className="pricing-comparison" role="list" aria-label="Ticket pricing comparison">
      {sorted.map((tier) => {
        const effective = getEffectivePrice(tier, now);
        const isBest = bestId != null && (tier.id ?? tier.name) === bestId;
        return (
          <article key={tier.id ?? tier.name} role="listitem"
            className={`pricing-comparison__tier${isBest ? ' pricing-comparison__tier--best' : ''}`}>
            <h3>{tier.name || 'General Admission'}</h3>
            {isBest && <span className="pricing-comparison__best">Best value</span>}
            <p className="pricing-comparison__price">{formatPrice(effective, tier.currency || 'NGN')}</p>
            {isEarlyBirdActive(tier, now) && (
              <>
                <p className="pricing-comparison__regular"><s>{formatPrice(tier.price, tier.currency || 'NGN')}</s></p>
                <EarlyBirdBadge tier={tier} now={now} />
              </>
            )}
            {onSelect && (
              <button type="button" onClick={() => onSelect(tier)}
                aria-label={`Select ${tier.name || 'ticket'} tier`}>
                Select
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
};
export default PricingComparison;
