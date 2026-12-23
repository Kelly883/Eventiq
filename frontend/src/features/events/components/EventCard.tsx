import React, { useState, useRef } from 'react';
import type { Event } from '../types/shared';
import { api, showToast } from '../../../lib/api';
import AvailabilityIndicator from '../../events-calendar/components/events/AvailabilityIndicator';
import AvailabilityBadge from './AvailabilityBadge';

const fallbackImage =
  'https://images.unsplash.com/photo-1492684223066-81342ee5ff30?w=600&h=400&fit=crop';

const CardSkeleton = () => (
  <div className="h-48 rounded bg-slate-100 animate-pulse" aria-hidden="true" />
);

// Price formatting helper. Currency comes from the API (tier/event);
// when the API sends none we render the bare amount instead of inventing
// one. "Free" is only for genuinely free events (is_free from the API);
// a 0 price without it is shown as 0, not relabelled.
const formatPrice = (price: number, currency?: string | null, isFree?: boolean): string => {
  if (isFree) return 'Free';
  const amount = price.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (!currency) return amount;
  const symbol =
    { NGN: '₦', USD: '$', EUR: '€', GBP: '£', GHS: '₵', KES: 'KSh', ZAR: 'R' }[
      currency.toUpperCase()
    ] ?? `${currency.toUpperCase()} `;
  return `${symbol}${amount}`;
};

export interface EventCardProps {
  event: Event;
  onClick?: (event: Event) => void;
  onFavoriteToggle?: (eventId: number) => void;
  /** PRD 301: wishlist 401 (guest/expired) — caller shows sign-in modal. */
  onWishlistAuthRequired?: (event: Event) => void;
  isFavorite?: boolean;
  loading?: boolean;
  onCheckFavorite?: (eventId: number) => Promise<boolean>;
  onAddToCart?: (event: Event) => void;
  /** Organizer list mode: status badge, sales progress, Edit/Delete. */
  onEdit?: (event: Event) => void;
  onDelete?: (event: Event) => void;
}

/**
 * Renders both event payloads the API actually sends:
 * - Organizer/EventResource: venue_name, start_datetime, banner_image_url,
 *   ticket_tiers[] with quantity/sold_count/available_count/price/currency.
 * - Public/EventPublicResource (GET /events): venue (string), start_date,
 *   image_url, ticket_price + tickets_remaining aggregates, and
 *   ticket_tiers[] reduced to id/name/price/currency/is_available.
 * Unknown stock/price renders nothing rather than a false "Sold Out".
 */
const EventCard = ({
  event,
  onClick,
  onFavoriteToggle,
  onWishlistAuthRequired,
  isFavorite,
  loading = false,
  onCheckFavorite,
  onAddToCart,
  onEdit,
  onDelete,
}: EventCardProps) => {
  const [favoriteState, setFavoriteState] = useState(isFavorite ?? false);
  const [isToggling, setIsToggling] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const previewTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The favorite button only renders when the caller opts in (handler or
  // known state). PRD 301: guests may see it too when the caller handles
  // the 401 with a sign-in modal + retry-after-login.
  const showFavorite =
    onFavoriteToggle !== undefined || isFavorite !== undefined || onCheckFavorite !== undefined
    || onWishlistAuthRequired !== undefined;

  React.useEffect(() => {
    if (onCheckFavorite && !isFavorite) {
      onCheckFavorite(event.id).then(setFavoriteState).catch(() => {});
    }
  }, [event.id, onCheckFavorite, isFavorite]);

  React.useEffect(() => {
    if (isFavorite !== undefined) setFavoriteState(isFavorite);
  }, [isFavorite]);

  React.useEffect(() => () => clearTimeout(previewTimeout.current), []);

  const handleFavoriteToggle = async () => {
    if (isToggling) return;
    const previous = favoriteState;
    const newState = !previous;
    setFavoriteState(newState); // Optimistic update
    setIsToggling(true);
    try {
      // skipSessionExpired: a wishlist 401 is handled here with the
      // sign-in modal (PRD 301), not the global session-expired redirect.
      const config = { skipSessionExpired: true } as Record<string, unknown>;
      if (newState) {
        await api.post('/favorites', { event_id: event.id }, config);
      } else {
        await api.delete(`/favorites/${event.id}`, config);
      }
      onFavoriteToggle?.(event.id);
    } catch (error) {
      setFavoriteState(previous); // Revert on error
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status === 401 && onWishlistAuthRequired) {
        onWishlistAuthRequired(event);
      } else {
        showToast?.('Could not update your favorites', 'Please try again.', 'error');
      }
    } finally {
      setIsToggling(false);
    }
  };

  const title = event.title || 'Untitled event';
  const venueName = event.venue_name || event.venue || 'Unknown venue';
  const dateValue = event.start_datetime || event.start_date || null;
  const parsedDate = dateValue ? new Date(dateValue) : null;
  const dateLabel = parsedDate && !Number.isNaN(parsedDate.getTime())
    ? parsedDate.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'Date TBA';
  const organizerRaw = (event as { organizer?: unknown }).organizer;
  const organizerName = typeof organizerRaw === 'string' ? organizerRaw
    : organizerRaw && typeof organizerRaw === 'object'
      ? ((organizerRaw as { name?: string; displayName?: string }).name ||
         (organizerRaw as { displayName?: string }).displayName || null)
      : null;
  const organizerAvatar = organizerRaw && typeof organizerRaw === 'object'
    ? ((organizerRaw as { avatar?: string; avatarUrl?: string }).avatar ||
       (organizerRaw as { avatarUrl?: string }).avatarUrl || null)
    : null;
  const isTrending = (event as { is_trending?: boolean; trending?: boolean }).is_trending === true ||
    (event as { trending?: boolean }).trending === true;
  const imageUrl = event.banner_image_url || event.image_url || fallbackImage;

  const tiers = event.ticket_tiers ?? [];

  // Price: public aggregate wins when the key is present (null = no
  // available tier); otherwise the cheapest tier's effective price.
  let price: number | null = null;
  let currency: string | undefined =
    (event as { currency?: string | null }).currency ?? undefined;
  const isFree = (event as { is_free?: boolean }).is_free === true;
  const minPrice = (event as { min_price?: number | null }).min_price;
  if (minPrice !== undefined && minPrice !== null) {
    price = minPrice;
    currency =
      currency ?? tiers.find((tier) => tier.currency)?.currency ?? undefined;
  } else if (event.ticket_price !== undefined) {
    price = event.ticket_price;
    currency = tiers.find((tier) => tier.currency)?.currency ?? undefined;
  } else if (tiers.length > 0) {
    const priced = tiers
      .map((tier) => ({
        amount: Number(
          (tier as { effective_price?: number | null }).effective_price ?? tier.price,
        ),
        currency: tier.currency,
      }))
      .filter((tier) => Number.isFinite(tier.amount))
      .sort((a, b) => a.amount - b.amount);
    if (priced.length > 0) {
      price = priced[0].amount;
      currency = priced[0].currency ?? undefined;
    }
  }

  // Availability: public tickets_remaining aggregate wins when present
  // (null = unlimited/unknown); otherwise aggregate the tiers. No stock
  // data at all -> no indicator, never a fabricated "Sold Out".
  let availability: 'available' | 'low' | 'sold_out' | null = null;
  let ticketsRemaining: number | undefined;
  if (event.tickets_remaining !== undefined) {
    if (event.tickets_remaining !== null) {
      ticketsRemaining = event.tickets_remaining;
      availability =
        ticketsRemaining <= 0
          ? 'sold_out'
          : (event.capacity ?? 0) > 0 && ticketsRemaining / (event.capacity as number) <= 0.2
            ? 'low'
            : 'available';
    }
  } else if (tiers.length > 0) {
    const known = tiers.filter(
      (tier) => tier.available_count != null || tier.quantity != null,
    );
    if (known.length > 0) {
      const total = known.reduce((sum, tier) => sum + (tier.quantity ?? 0), 0);
      ticketsRemaining = known.reduce(
        (sum, tier) =>
          sum +
          (tier.available_count ??
            Math.max(0, (tier.quantity ?? 0) - (tier.sold_count ?? 0))),
        0,
      );
      availability =
        ticketsRemaining <= 0
          ? 'sold_out'
          : total > 0 && ticketsRemaining / total <= 0.2
            ? 'low'
            : 'available';
    } else if (
      tiers.every(
        (tier) => (tier as { is_available?: boolean }).is_available === false,
      )
    ) {
      availability = 'sold_out';
      ticketsRemaining = 0;
    }
  }

  const showPreviewHandler = () => {
    clearTimeout(previewTimeout.current);
    previewTimeout.current = setTimeout(() => setShowPreview(true), 200);
  };

  const hidePreviewHandler = () => {
    clearTimeout(previewTimeout.current);
    previewTimeout.current = setTimeout(() => setShowPreview(false), 200);
  };

  if (loading) {
    return (
      <article
        className="event-card group relative rounded-lg overflow-hidden border border-gray-200 bg-white"
        aria-busy="true"
        aria-label={`Loading event: ${event.title}`}
      >
        <CardSkeleton />
      </article>
    );
  }

  // The article itself is not interactive (no role=button/tabIndex): the
  // View Event / favorite / add-to-cart buttons inside are the keyboard
  // targets, which keeps axe nested-interactive clean. Mouse users can
  // still click anywhere on the card.
  return (
    <article
      className={`event-card group relative min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-indigo-100 ${onClick ? 'cursor-pointer' : ''}`}
      onClick={onClick ? () => onClick(event) : undefined}
      onMouseEnter={showPreviewHandler}
      onMouseLeave={hidePreviewHandler}
    >
      <div className="event-image-container relative h-48 w-full">
        <img
          src={imageUrl}
          alt={title}
          className="event-image w-full h-full object-cover transition-opacity duration-300 group-hover:opacity-80"
          loading="lazy"
          onError={(e) => {
            if (e.currentTarget.src !== fallbackImage) e.currentTarget.src = fallbackImage;
          }}
        />
        {showPreview && (
          <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200">
            <span className="text-white text-sm">Preview</span>
          </div>
        )}
        <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 via-black/40 to-transparent p-3">
          <h3
            className="line-clamp-2 text-white text-sm font-medium"
            style={{ lineHeight: '1.2em' }}
            title={title}
          >
            {title.length > 40 ? title.slice(0, 40) + '...' : title}
          </h3>
          <p className="text-xs text-white/80 mt-1" title={venueName}>
            {venueName}
          </p>
        </div>
        {parsedDate && !Number.isNaN(parsedDate.getTime()) && (
          <div aria-hidden="true" className="absolute bottom-14 left-3 rounded-xl bg-white/95 px-2.5 py-1 text-center shadow-sm">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-indigo-600">
              {parsedDate.toLocaleDateString(undefined, { month: 'short' })}
            </span>
            <span className="block text-base font-extrabold leading-none text-slate-900">{parsedDate.getDate()}</span>
          </div>
        )}
        <div className="absolute top-3 left-3 flex max-w-[calc(100%-4rem)] flex-wrap items-center gap-1.5">
          {(price !== null || isFree) && (
            <span className="rounded-full bg-white/95 px-2.5 py-1 text-xs font-bold text-indigo-700 shadow-sm">
              {formatPrice(price ?? 0, currency, isFree)}
            </span>
          )}
          {typeof event.category === 'string' && event.category && (
            <span className="max-w-full truncate rounded-full bg-indigo-600/90 px-2.5 py-1 text-xs font-semibold capitalize text-white shadow-sm">
              {event.category}
            </span>
          )}
          {isTrending && (
            <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Trending</span>
          )}
          {availability !== null && ticketsRemaining !== undefined && (event.capacity ?? 0) > 0 ? (
            <AvailabilityBadge ticketsAvailable={ticketsRemaining} ticketsTotal={event.capacity as number} />
          ) : availability !== null && availability !== 'available' ? (
            <AvailabilityIndicator availability={availability} ticketsRemaining={ticketsRemaining} />
          ) : null}
        </div>
        {showFavorite && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleFavoriteToggle();
            }}
            disabled={isToggling}
            aria-pressed={favoriteState}
            aria-label={
              favoriteState
                ? `Remove ${event.title} from favorites`
                : `Add ${event.title} to favorites`
            }
            title={favoriteState ? 'Remove from favorites' : 'Add to favorites'}
            className="absolute top-3 right-3 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-white/95 text-gray-600 shadow-sm hover:text-red-500 focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:outline-none disabled:opacity-50"
          >
            <svg
              className={`w-4 h-4 ${favoriteState ? 'text-red-500' : ''}`}
              fill={favoriteState ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth={2}
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"
              />
            </svg>
          </button>
        )}
      </div>
      <div className="flex min-h-[160px] min-w-0 flex-col gap-2 p-4 pb-16">
        <span className="break-words text-sm text-gray-700">{venueName}</span>
        <p className="text-xs text-gray-500">{dateLabel}</p>
        {organizerName && (
          <p className="flex items-center gap-2 text-xs text-gray-600">
            {organizerAvatar ? (
              <img src={organizerAvatar} alt="" loading="lazy" className="h-5 w-5 rounded-full object-cover" />
            ) : (
              <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700">{organizerName.charAt(0).toUpperCase()}</span>
            )}
            <span>{organizerName}</span>
          </p>
        )}
        {(onEdit || onDelete) && (
          <>
            <span className="inline-flex w-fit rounded-full border border-gray-200 px-2 py-0.5 text-xs font-medium capitalize text-gray-700">
              {({ live: 'Published', past: 'Archived' } as Record<string, string>)[event.status] || event.status || 'Draft'}
            </span>
            {tiers.some((t) => t.quantity != null) && (
              <p className="text-xs text-gray-500">
                {tiers.reduce((sum, t) => sum + (t.sold_count ?? 0), 0)}/
                {tiers.reduce((sum, t) => sum + (t.quantity ?? 0), 0)} tickets sold
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {onEdit && (
                <button type="button" onClick={(e) => { e.stopPropagation(); onEdit(event); }}
                  className="px-3 py-1.5 rounded-md border border-gray-300 text-sm font-medium"
                  aria-label={`Edit ${title}`}>Edit</button>
              )}
              {onDelete && (
                <button type="button" onClick={(e) => { e.stopPropagation(); onDelete(event); }}
                  className="px-3 py-1.5 rounded-md border border-rose-300 text-sm font-medium text-rose-700"
                  aria-label={`Delete ${title}`}>Delete</button>
              )}
            </div>
          </>
        )}
        {onAddToCart && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAddToCart(event);
            }}
            className="w-full px-4 py-2 rounded-md font-medium transition-colors hover:bg-primary-100 hover:text-primary-700"
            aria-label={`Add ${event.title} to cart`}
            title="Add to cart"
          >
            Add to Cart
          </button>
        )}
      </div>
      {onClick && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClick(event);
          }}
          className="absolute bottom-3 right-3 inline-flex min-h-[44px] items-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
          aria-label={`View details for ${event.title}`}
        >
          View Event
        </button>
      )}
    </article>
  );
};

export default React.memo(EventCard);
