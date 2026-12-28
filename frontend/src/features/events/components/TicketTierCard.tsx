import React, { useEffect, useRef, useState } from 'react';
import { useCartContext } from '../../../features/checkout/context/CartContext';
import type { SharedTicketTier } from '../types/shared';

function formatPrice(price: number | string | null | undefined, currency?: string | null): string {
  if (price == null || price === '') return '—';
  const num = Number(price);
  if (!Number.isFinite(num)) return '—';
  const code = (currency || 'NGN').toUpperCase();
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency', currency: code,
      minimumFractionDigits: Number.isInteger(num) ? 0 : 2, maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${code} ${num.toLocaleString()}`;
  }
}

const formatDate = (value?: string | null): string | null => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

export interface TicketTierCardProps {
  tier: SharedTicketTier | null;
  onSelect?: () => void | Promise<void>;
  onClick?: (tier: SharedTicketTier) => void;
  loading?: boolean;
  showEarlyBirdBadge?: boolean;
  eventTitle?: string;
  eventDate?: string;
  eventVenue?: string;
  /** Controlled quantity picker (event detail buy path). */
  quantity?: number;
  onQuantityChange?: (quantity: number) => void;
  minQuantity?: number;
  maxQuantity?: number;
  selectLabel?: string;
  /** Why buying is blocked (sold out / cap reached); replaces controls. */
  disabledReason?: string | null;
  inCartCount?: number;
  footer?: React.ReactNode;
  /** Sold unit ("ticket" default, "table" for table tiers). */
  unitSingular?: string;
  unitPlural?: string;
  /** e.g. "Each table seats 5 · price is per table". */
  unitNote?: string | null;
  /** Clamp/limit explanation shown under the quantity picker. */
  quantityMessage?: string | null;
}

/**
 * Ticket tier card: name, effective price (early bird when genuinely
 * active per the backend contract), benefits, image, remaining quantity,
 * sales window, per-customer limit, and a select action wired to cart.
 * A rejected onSelect/addToCart surfaces an error and resets the button
 * instead of leaving a stuck "Added to cart!" state.
 */
const TicketTierCard = ({ tier, onSelect, onClick, loading = false, showEarlyBirdBadge = true, eventTitle, eventDate, eventVenue, quantity: quantityProp, onQuantityChange, minQuantity = 1, maxQuantity, selectLabel, disabledReason, inCartCount, footer, unitSingular = 'ticket', unitPlural = 'tickets', unitNote, quantityMessage }: TicketTierCardProps) => {
  const { cart, addToCart } = useCartContext();
  const [added, setAdded] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [benefitsExpanded, setBenefitsExpanded] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  if (loading && !tier) {
    return <div className="ticket-tier-card ticket-tier-card--skeleton" aria-busy="true" aria-label="Loading ticket tier" />;
  }
  if (!tier) return null;

  const name = tier.name || 'General Admission';
  const currency = tier.currency;
  const regularPrice = Number(tier.price);
  const earlyBirdPrice = tier.early_bird_price != null ? Number(tier.early_bird_price) : null;
  const earlyBirdActive = showEarlyBirdBadge && earlyBirdPrice != null && earlyBirdPrice > 0 &&
    Number.isFinite(regularPrice) && earlyBirdPrice < regularPrice &&
    (tier.is_early_bird_active === true ||
      (tier.is_early_bird_active == null && !!tier.early_bird_end_date &&
        new Date() < new Date(tier.early_bird_end_date)));
  const effectivePrice = tier.effective_price != null ? Number(tier.effective_price)
    : earlyBirdActive ? earlyBirdPrice : regularPrice;
  const quantity = tier.quantity;
  const soldCount = tier.sold_count ?? 0;
  const availableCount = tier.available_count ?? tier.remaining ?? (quantity != null ? Math.max(0, quantity - soldCount) : null);
  const now = new Date();
  const notYetOnSale = !!tier.sales_start_date && now < new Date(tier.sales_start_date);
  const salesEnded = !!tier.sales_end_date && now > new Date(tier.sales_end_date);
  const isSoldOut = tier.is_sold_out === true || tier.sold_out === true || tier.is_available === false ||
    (availableCount != null && availableCount <= 0);
  const unavailable = isSoldOut || notYetOnSale || salesEnded;
  const benefits = (tier.benefits_description || tier.description || '').trim();
  const salesEndLabel = formatDate(tier.sales_end_date);
  const salesStartLabel = formatDate(tier.sales_start_date);

  const selectedCount = cart
    .filter((item) => item.ticketTierId === (tier.id || name))
    .reduce((sum, item) => sum + (item.quantity ?? 1), 0);

  const handleSelect = async () => {
    if (unavailable || selecting || added) return;
    onClick?.(tier);
    if (!onSelect && !addToCart) return;
    setSelecting(true);
    setError(null);
    try {
      if (onSelect) {
        await onSelect();
      } else {
        await addToCart?.({
        ticketTierId: tier.id || name,
        quantity: quantityProp ?? 1,
        unitPrice: Number.isFinite(effectivePrice) ? effectivePrice : 0,
        eventTitle: eventTitle || name,
        eventDate: eventDate || '',
        eventVenue: eventVenue || '',
        tierName: name,
        currency: currency || undefined,
        });
      }
      setAdded(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setAdded(false), 2000);
    } catch {
      setAdded(false);
      setError('Could not add this ticket. Please try again.');
    } finally {
      setSelecting(false);
    }
  };

  return (
    <div className="ticket-tier-card" style={{ flexShrink: 0 }}
      aria-label={`${name} ticket tier, ${formatPrice(effectivePrice, currency)}`}>
      {tier.tier_image_url ? (
        <img src={tier.tier_image_url} alt="" loading="lazy" className="ticket-tier-card__image"
          onError={(e) => { e.currentTarget.style.display = 'none'; }} />
      ) : null}
      <div className="ticket-tier-card__info">
        <h3 className="ticket-tier-card__name font-semibold">{name}</h3>
        <span className="ticket-tier-card__price">{effectivePrice === 0 ? 'Free' : formatPrice(effectivePrice, currency)}</span>
        {earlyBirdActive && (
          <span className="ticket-tier-card__early-bird">
            Early Bird: {formatPrice(earlyBirdPrice, currency)} ({Math.round((1 - earlyBirdPrice / regularPrice) * 100)}% off)
            {' '}<s>{formatPrice(regularPrice, currency)}</s>
          </span>
        )}
      </div>
      {unitNote && <p className="ticket-tier-card__unit-note text-sm">{unitNote}</p>}
      {benefits && (
        <div className="ticket-tier-card__benefits">
          <p>{benefitsExpanded || benefits.length <= 160 ? benefits : `${benefits.slice(0, 160).trimEnd()}…`}</p>
          {benefits.length > 160 && (
            <button type="button" onClick={() => setBenefitsExpanded((v) => !v)} aria-expanded={benefitsExpanded}>
              {benefitsExpanded ? 'Show less' : 'Read more'}
            </button>
          )}
        </div>
      )}
      {availableCount != null && (
        <p className="ticket-tier-card__remaining">
          {isSoldOut ? 'Sold out' : `${availableCount} ${availableCount === 1 ? unitSingular : unitPlural} remaining`}
          {quantity != null ? ` of ${quantity}` : ''}
          {tier.max_per_customer != null ? ` · Max ${tier.max_per_customer} per customer` : ''}
          {inCartCount ? ` · ${inCartCount} already in your cart` : ''}
        </p>
      )}
      {quantity != null && quantity > 0 && availableCount != null && (
        <>
          <div className="ticket-tier-card__progress h-2 w-full overflow-hidden rounded" role="progressbar"
            aria-label={`${name} tickets sold`} aria-valuemin={0} aria-valuemax={quantity}
            aria-valuenow={Math.min(quantity, Math.max(0, quantity - availableCount))}>
            <div className="h-full bg-indigo-500" style={{ width: `${Math.min(100, Math.max(0, ((quantity - availableCount) / quantity) * 100))}%` }} />
          </div>
        </>
      )}
      {(salesStartLabel || salesEndLabel) && (
        <p className="ticket-tier-card__sales-window">
          {notYetOnSale && salesStartLabel ? `On sale from ${salesStartLabel}`
            : salesEndLabel ? `On sale until ${salesEndLabel}` : `On sale from ${salesStartLabel}`}
        </p>
      )}
      {tier.max_per_customer != null && availableCount == null && (
        <p className="ticket-tier-card__limit">Max {tier.max_per_customer} per customer</p>
      )}
      {error && <p role="alert" className="ticket-tier-card__error">{error}</p>}
      {disabledReason ? (
        <p className="ticket-tier-card__disabled mt-3 text-sm font-medium">{disabledReason}</p>
      ) : quantityProp != null && onQuantityChange ? (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor={`tier-${tier.id ?? name}-quantity`} className="ticket-tier-card__quantity-label mb-1 block text-xs font-medium">
              {unitSingular === 'ticket' ? 'Quantity' : `Number of ${unitPlural}`}{minQuantity > 1 ? ` (min ${minQuantity})` : ''}{maxQuantity != null && Number.isFinite(maxQuantity) ? ` (max ${maxQuantity})` : ''}
            </label>
            <div className="flex items-center gap-1">
              <button type="button" aria-label={`Decrease quantity for ${name}`} disabled={quantityProp <= minQuantity}
                onClick={() => onQuantityChange(Math.max(minQuantity, quantityProp - 1))}
                className="ticket-tier-card__stepper h-11 w-11 rounded-lg border disabled:opacity-40">−</button>
              <input id={`tier-${tier.id ?? name}-quantity`} type="number" min={minQuantity}
                max={maxQuantity != null && Number.isFinite(maxQuantity) ? maxQuantity : undefined}
                value={quantityProp}
                onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onQuantityChange(v); }}
                className="ticket-tier-card__quantity-input h-11 w-16 rounded-lg border text-center" />
              <button type="button" aria-label={`Increase quantity for ${name}`}
                disabled={maxQuantity != null && quantityProp >= maxQuantity}
                onClick={() => onQuantityChange(quantityProp + 1)}
                className="ticket-tier-card__stepper h-11 w-11 rounded-lg border disabled:opacity-40">+</button>
            </div>
          </div>
          {Number.isFinite(effectivePrice) && (
            <p className="ticket-tier-card__total text-sm">Total{unitSingular !== 'ticket' ? ` for ${quantityProp} ${quantityProp === 1 ? unitSingular : unitPlural}` : ''}: {formatPrice(effectivePrice * quantityProp, currency)}</p>
          )}
          {quantityMessage && (
            <p role="status" className="ticket-tier-card__quantity-message w-full text-sm font-medium">{quantityMessage}</p>
          )}
        </div>
      ) : null}
      {!disabledReason && (
      <div className="ticket-tier-card__select">
        {loading || selecting ? (
          <span className="ticket-tier-card__select-loading" role="status">Selecting...</span>
        ) : (
          <button type="button" onClick={handleSelect}
            disabled={unavailable || (!onSelect && !onClick)}
            className={`ticket-tier-card__select-button ${added ? 'opacity-80' : ''}`}
            aria-label={isSoldOut ? 'Sold out' : salesEnded ? 'Sales ended' : notYetOnSale ? 'Not yet on sale' : selectLabel || `Add ${name} ticket to cart`}>
            <span>{added ? 'Added to cart ✓' : isSoldOut ? 'Sold Out' : salesEnded ? 'Sales Ended'
              : notYetOnSale ? 'Not Yet On Sale' : selectLabel || (selectedCount ? `${selectedCount} Selected` : 'Select Ticket')}</span>
          </button>
        )}
      </div>
      )}
      {footer}
    </div>
  );
};
export default React.memo(TicketTierCard);
