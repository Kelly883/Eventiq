import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { useCartContext } from '../../../features/checkout/context/CartContext';
import { toast } from '@/lib/toast';
import OrganizerCard from '../components/OrganizerCard';
import PricingWindow from '../components/PricingWindow';
import TicketTierCard from '../components/TicketTierCard';
import { sanitizeEditorHtml } from '../components/RichTextEditor.jsx';
import { useEventDetail, useEventPricing, useRelatedEvents } from '../hooks/useDiscovery';
import WishlistSignInModal from '../components/WishlistSignInModal';
import {
  savePendingWishlist, consumePendingWishlist, clearPendingWishlist,
} from '../utils/pendingWishlist';
import {
  buildCartItem,
  cartQuantityForTier,
  clampQuantity,
  eventCategory,
  eventEnd,
  eventImage,
  eventStart,
  eventTitle,
  eventVenue,
  eventVenueAddress,
  extractRows,
  dedupeRelated,
  formatMoney,
  tierLimitReason,
  tierQuantityBounds,
  tierUnit,
  tierRemaining,
  tierSoldOut,
  tierUnitPrice,
} from '../utils/publicEvent';

/** Format an ISO datetime in the event's own timezone when the API sends one. */
function formatEventDateTime(iso, timezone) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const options = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat(undefined, {
      ...options,
      ...(timezone ? { timeZone: timezone, timeZoneName: 'short' } : {}),
    }).format(date);
  } catch {
    // Unknown timezone string from the API: fall back to the viewer's zone
    // rather than blanking the date.
    return new Intl.DateTimeFormat(undefined, options).format(date);
  }
}

function setMetaTag(selector, attributes) {
  let tag = document.head.querySelector(selector);
  const created = !tag;
  if (!tag) {
    tag = document.createElement('meta');
    document.head.appendChild(tag);
  }
  const previous = {};
  Object.entries(attributes).forEach(([name, value]) => {
    previous[name] = tag.getAttribute(name);
    if (value == null) tag.removeAttribute(name);
    else tag.setAttribute(name, value);
  });
  return () => {
    if (created) {
      tag.remove();
      return;
    }
    Object.entries(previous).forEach(([name, value]) => {
      if (value == null) tag.removeAttribute(name);
      else tag.setAttribute(name, value);
    });
  };
}

/** Per-event document title + description/OG/Twitter meta, restored on exit. */
function useEventSeo(event) {
  useEffect(() => {
    if (!event) return undefined;
    const title = `${eventTitle(event)} | EventIQ`;
    const description = (event.description || `Get tickets for ${eventTitle(event)} on EventIQ.`)
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    const image = eventImage(event);
    const url = window.location.href;

    const previousTitle = document.title;
    document.title = title;
    const restores = [
      setMetaTag('meta[name="description"]', { name: 'description', content: description }),
      setMetaTag('meta[property="og:title"]', { property: 'og:title', content: title }),
      setMetaTag('meta[property="og:description"]', {
        property: 'og:description',
        content: description,
      }),
      setMetaTag('meta[property="og:type"]', { property: 'og:type', content: 'website' }),
      setMetaTag('meta[property="og:url"]', { property: 'og:url', content: url }),
      setMetaTag('meta[name="twitter:card"]', {
        name: 'twitter:card',
        content: image ? 'summary_large_image' : 'summary',
      }),
      setMetaTag('meta[name="twitter:title"]', { name: 'twitter:title', content: title }),
      setMetaTag('meta[name="twitter:description"]', {
        name: 'twitter:description',
        content: description,
      }),
    ];
    if (image) {
      restores.push(
        setMetaTag('meta[property="og:image"]', { property: 'og:image', content: image }),
        setMetaTag('meta[name="twitter:image"]', { name: 'twitter:image', content: image }),
      );
    }
    return () => {
      document.title = previousTitle;
      restores.forEach((restore) => restore());
    };
  }, [event]);
}

const DetailSkeleton = () => (
  <div aria-busy="true" role="status" aria-label="Loading event">
    <div className="h-64 w-full animate-pulse rounded-xl bg-slate-200 mb-6" />
    <div className="h-8 w-2/3 animate-pulse rounded bg-slate-200 mb-4" />
    <div className="h-4 w-1/2 animate-pulse rounded bg-slate-200 mb-2" />
    <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200 mb-6" />
    <div className="h-40 w-full animate-pulse rounded-xl bg-slate-200" />
    <span className="sr-only">Loading event…</span>
  </div>
);

const EventDetailPage = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading: authLoading } = useAuthContext();
  const { cart, addToCart } = useCartContext();

  const [quantities, setQuantities] = useState({});
  const [addedTierId, setAddedTierId] = useState(null);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [wishlistModalOpen, setWishlistModalOpen] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [clampMessages, setClampMessages] = useState({});

  // PRD 217: discovery hooks own detail/related/pricing fetching+caching.
  const detail = useEventDetail(eventId);
  const event = detail.event && detail.event.id != null ? detail.event : null;
  const status = detail.isLoading && !event
    ? 'loading'
    : detail.error
      ? (detail.error?.response?.status === 404 ? 'not-found' : 'error')
      : event ? 'ready' : detail.isLoading ? 'loading' : 'not-found';
  const { related: relatedRaw, isLoading: isLoadingRelated, error: relatedError, refetch: refetchRelated } =
    useRelatedEvents(status === 'ready' ? eventId : null, 4);
  const relatedEvents = dedupeRelated(relatedRaw, eventId);
  const { pricing: pricingData, error: pricingError } =
    useEventPricing(status === 'ready' ? eventId : null);
  const pricing = (() => {
    const current = pricingData?.current_pricing ?? pricingData?.fallback_pricing ?? null;
    const next = pricingData?.next_pricing ?? null;
    return current?.price != null || next?.price != null
      ? {
          currentPrice: current?.price ?? null,
          nextPrice: next?.price ?? null,
          nextPriceChangeAt: next?.start_date_time ?? current?.end_date_time ?? null,
        }
      : null;
  })();

  useEffect(() => {
    // Per-event state must not bleed across navigation to another event.
    setAddedTierId(null);
    setQuantities({});
    setIsFavorite(false);
    setClampMessages({});
  }, [eventId]);

  useEffect(() => {
    if (reloadCount > 0) void detail.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadCount]);

  useEffect(() => {
    if (pricingError) toast.error('Could not load pricing information. Please try again later.');
  }, [pricingError]);

  // Favorite state (endpoint requires auth; guests get the sign-in
  // modal). PRD 301: a pending wishlist add from before sign-in is
  // retried exactly once here, before the ids fetch.
  useEffect(() => {
    if (!user || status !== 'ready') return undefined;
    let cancelled = false;
    (async () => {
      const pending = consumePendingWishlist();
      if (pending && Number(pending.eventId) === Number(eventId)) {
        try {
          await api.post('/favorites', { event_id: pending.eventId },
            { skipSessionExpired: true });
          if (!cancelled) {
            setIsFavorite(true);
            toast.success('Added to your wishlist');
          }
        } catch {
          if (!cancelled) toast.error('Could not add to your wishlist. Please try again.');
        }
      } else if (pending) {
        // Pending add for a different event: still honour it.
        api.post('/favorites', { event_id: pending.eventId },
          { skipSessionExpired: true }).catch(() => {});
      }
      try {
        const res = await api.get('/favorites/ids');
        if (cancelled) return;
        const ids = res.data?.data?.ids ?? res.data?.ids ?? [];
        setIsFavorite((Array.isArray(ids) ? ids : []).map(Number).includes(Number(eventId)));
      } catch { /* heart stays in its current state */ }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, eventId, status]);

  useEventSeo(event);

  const tiers = useMemo(
    () => (Array.isArray(event?.ticket_tiers) ? event.ticket_tiers : []),
    [event],
  );
  const allSoldOut = tiers.length > 0 && tiers.every((tier) => tierSoldOut(tier));

  const handleAddToCart = useCallback(
    async (tier, quantity) => {
      await addToCart(buildCartItem(event, tier, quantity));
      setAddedTierId(tier.id);
      toast.success(`${quantity} × ${tier.name || 'ticket'} added to your cart`);
    },
    [addToCart, event],
  );

  const handleFavorite = async () => {
    if (!user) {
      // PRD 301: persist the intended add and ask via modal; the add
      // retries automatically after sign-in returns here.
      savePendingWishlist(event.id, location.pathname);
      setWishlistModalOpen(true);
      return;
    }
    if (favoriteBusy) return;
    const next = !isFavorite;
    setIsFavorite(next);
    setFavoriteBusy(true);
    try {
      const config = { skipSessionExpired: true };
      if (next) await api.post('/favorites', { event_id: event.id }, config);
      else await api.delete(`/favorites/${event.id}`, config);
    } catch (err) {
      setIsFavorite(!next);
      if (err?.response?.status === 401 && next) {
        // Expired session: same modal + retry-after-login path.
        savePendingWishlist(event.id, location.pathname);
        setWishlistModalOpen(true);
      } else {
        toast.error('Could not update your favorites. Please try again.');
      }
    } finally {
      setFavoriteBusy(false);
    }
  };

  const handleShare = async () => {
    const url = `${window.location.origin}${location.pathname}`;
    const shareData = {
      title: eventTitle(event),
      text: (event.description || `Check out ${eventTitle(event)} on EventIQ`)
        .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200),
      url,
    };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return; // user dismissed sheet
        // fall through to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied to clipboard');
    } catch {
      toast.error(`Could not copy the link. Copy it manually: ${url}`);
    }
  };

  const category = event ? eventCategory(event) : null;
  const organizer =
    event?.organizer && typeof event.organizer === 'object' ? event.organizer : null;
  const organizerName = organizer?.name || organizer?.displayName || null;
  const organizerAvatar = organizer?.avatar || organizer?.avatarUrl || null;
  const startLabel = event ? formatEventDateTime(eventStart(event), event.timezone) : null;
  const endLabel = event ? formatEventDateTime(eventEnd(event), event.timezone) : null;
  // Same calendar day: "Sat, Jan 16, 2027, 6:00 PM – 11:00 PM GMT+1"
  // instead of repeating the full date (and timezone) at both ends.
  const whenLabel = (() => {
    if (!startLabel) return endLabel;
    if (!endLabel || endLabel === startLabel) return startLabel;
    const start = new Date(eventStart(event));
    const end = new Date(eventEnd(event));
    const sameDay = !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) &&
      start.toDateString() === end.toDateString();
    if (!sameDay) return `${startLabel} – ${endLabel}`;
    try {
      const endTime = new Intl.DateTimeFormat(undefined, {
        hour: 'numeric', minute: '2-digit',
        ...(event.timezone ? { timeZone: event.timezone, timeZoneName: 'short' } : {}),
      }).format(end);
      const startNoTz = startLabel.replace(/\s+[A-Z]{2,5}[+-]?\d*$/, '');
      return `${startNoTz} – ${endTime}`;
    } catch {
      return `${startLabel} – ${endLabel}`;
    }
  })();
  const venue = event ? eventVenue(event) : null;
  const venueAddress = event ? eventVenueAddress(event) : null;
  const image = event ? eventImage(event) : null;
  // Step 199: capacity from the event + real tier remaining counts.
  const tierRemainingTotal = tiers.reduce((sum, tier) => {
    const remaining = tierRemaining(tier);
    return remaining === null ? sum : sum + remaining;
  }, 0);
  const hasTierRemaining = tiers.some((tier) => tierRemaining(tier) !== null);
  const capacity = event?.capacity != null ? Number(event.capacity) : null;
  const ticketsRemaining = event?.tickets_remaining != null
    ? Number(event.tickets_remaining)
    : (hasTierRemaining ? tierRemainingTotal : null);
  const directionsUrl = (() => {
    if (event?.latitude != null && event?.longitude != null) {
      return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${event.latitude},${event.longitude}`)}`;
    }
    const query = [venue, venueAddress].filter(Boolean).join(', ');
    return query
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query)}`
      : null;
  })();
  const descriptionHtml = event?.description && /<[a-z][\s\S]*>/i.test(event.description)
    ? sanitizeEditorHtml(event.description)
    : null;
  // Ended only when the dates actually say so: a past end instant, or a
  // date-only end before today (a date-only end today may still be running).
  const hasEnded = (() => {
    const end = event ? eventEnd(event) : null;
    if (!end) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(end))) {
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      return String(end) < today;
    }
    const endDate = new Date(end);
    return !Number.isNaN(endDate.getTime()) && endDate.getTime() < Date.now();
  })();
  // Cheapest buyable tier drives the from-price chip + sticky bar. Sold-out
  // tiers never set the advertised price; no tiers means no price claim.
  const buyableTiers = tiers.filter((tier) => !tierSoldOut(tier));
  const pricedBuyable = buyableTiers
    .map((tier) => ({ price: tierUnitPrice(tier), currency: tier.currency ?? event?.currency ?? null }))
    .filter((entry) => entry.price != null)
    .sort((a, b) => a.price - b.price);
  const fromPrice = pricedBuyable[0] ?? null;
  const fromPriceLabel = fromPrice
    ? (fromPrice.price === 0 ? 'Free' : `from ${formatMoney(fromPrice.price, fromPrice.currency)}`)
    : null;
  const ticketsStateLabel = hasEnded
    ? 'This event has ended'
    : tiers.length === 0
      ? 'No tickets on sale yet'
      : allSoldOut
        ? 'Sold out'
        : fromPriceLabel;
  const canBuy = !hasEnded && tiers.length > 0 && !allSoldOut;
  const fromCalendar = typeof location.state?.fromCalendar === 'string' &&
    /^\/events\/calendar(\?|$)/.test(location.state.fromCalendar)
    ? location.state.fromCalendar
    : null;

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-50">
      <div className="mx-auto w-full min-w-0 max-w-4xl px-4 py-6 pb-10 sm:py-8 sm:pb-12">
        <div className="mb-4">
          <Link
            to={fromCalendar ?? '/events'}
            className="inline-flex min-h-[44px] items-center rounded-full px-2 text-sm font-semibold text-indigo-700 underline-offset-2 hover:underline"
          >
            {fromCalendar ? '← Back to calendar' : '← Back to events'}
          </Link>
        </div>

        {status === 'loading' && <DetailSkeleton />}

        {status === 'not-found' && (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-xl font-bold text-slate-900">Event not found</h1>
            <p className="mt-1 text-sm text-slate-500">Event no longer available.</p>
            <Link
              to="/events"
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
            >
              Browse events
            </Link>
          </div>
        )}

        {status === 'error' && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center shadow-sm">
            <h1 className="text-xl font-bold text-slate-900">Couldn’t load this event</h1>
            <p className="mt-1 text-sm text-red-600">
              Please check your connection and try again.
            </p>
            <button
              type="button"
              onClick={() => setReloadCount((count) => count + 1)}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
            >
              Retry
            </button>
          </div>
        )}

        {status === 'ready' && event && (
          <div className="min-w-0">
            <section className="relative mb-6 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 text-white shadow-lg shadow-indigo-200">
              {image && (
                <img
                  src={image}
                  alt={eventTitle(event)}
                  className="h-56 w-full object-cover sm:h-72"
                />
              )}
              <div className="p-5 sm:p-6">
                {(category || allSoldOut || hasEnded) && (
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    {category && (
                      <Link
                        to={`/events?category=${encodeURIComponent(category.slug)}`}
                        className="inline-flex min-h-[44px] items-center rounded-full bg-white/15 px-4 text-xs font-semibold text-white backdrop-blur-sm hover:bg-white/25"
                      >
                        {category.name}
                      </Link>
                    )}
                    {hasEnded && (
                      <span className="inline-flex min-h-[44px] items-center rounded-full bg-white px-4 text-xs font-bold text-slate-700">
                        Event ended
                      </span>
                    )}
                    {allSoldOut && !hasEnded && (
                      <span className="inline-flex min-h-[44px] items-center rounded-full bg-white px-4 text-xs font-bold text-red-700">
                        Sold out
                      </span>
                    )}
                  </div>
                )}
                <div className="flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
                  <h1 className="w-full min-w-0 break-words text-[1.65rem] font-extrabold leading-tight tracking-tight sm:w-auto sm:flex-1 sm:text-3xl">
                    {eventTitle(event)}
                  </h1>
                  <div className="flex flex-wrap gap-2 sm:shrink-0">
                    <button
                      type="button"
                      onClick={handleShare}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-white/15 px-4 text-sm font-semibold text-white backdrop-blur-sm hover:bg-white/25"
                    >
                      Share
                    </button>
                    <button
                      type="button"
                      onClick={handleFavorite}
                      disabled={favoriteBusy || authLoading}
                      aria-busy={authLoading || undefined}
                      aria-pressed={isFavorite}
                      className="inline-flex min-h-[44px] items-center rounded-full bg-white/15 px-4 text-sm font-semibold text-white backdrop-blur-sm hover:bg-white/25 disabled:opacity-50"
                    >
                      {isFavorite ? '♥ Saved to favorites' : '♡ Save to favorites'}
                    </button>
                  </div>
                </div>
                <dl className="mt-5 flex flex-wrap gap-2" aria-label="Event facts">
                  {startLabel && (
                    <div className="min-w-[160px] flex-1 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                      <dt className="text-xs font-medium text-indigo-100">When</dt>
                      <dd className="break-words text-sm font-semibold">
                        {whenLabel}
                      </dd>
                    </div>
                  )}
                  {venue && (
                    <div className="min-w-[160px] flex-1 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                      <dt className="text-xs font-medium text-indigo-100">Where</dt>
                      <dd className="break-words text-sm font-semibold">
                        {venue}
                        {venueAddress && venueAddress !== venue ? `, ${venueAddress}` : ''}
                      </dd>
                      {directionsUrl && (
                        <a href={directionsUrl} target="_blank" rel="noreferrer"
                          className="inline-flex min-h-[44px] items-center text-sm font-semibold text-white underline underline-offset-2 hover:text-indigo-100">
                          Get directions
                        </a>
                      )}
                    </div>
                  )}
                  <div className="min-w-[160px] flex-1 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                    <dt className="text-xs font-medium text-indigo-100">Tickets</dt>
                    <dd className="break-words text-sm font-semibold">
                      {ticketsStateLabel ?? 'See ticket options below'}
                    </dd>
                  </div>
                  {(capacity !== null || (ticketsRemaining !== null && ticketsRemaining > 0)) && (
                    <div className="min-w-[160px] flex-1 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                      <dt className="text-xs font-medium text-indigo-100">Capacity</dt>
                      <dd className="break-words text-sm font-semibold">
                        {capacity !== null ? `${capacity.toLocaleString()} attendees` : ''}
                        {capacity !== null && ticketsRemaining !== null && ticketsRemaining > 0 ? ' · ' : ''}
                        {ticketsRemaining !== null && ticketsRemaining > 0
                          ? `${ticketsRemaining.toLocaleString()} tickets remaining`
                          : ''}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
            </section>

            {organizerName && (
              <div className="mb-6">
                <h2 className="mb-2 text-sm font-semibold text-slate-800">Organizer</h2>
                <OrganizerCard
                  organizer={{
                    id: organizer?.id,
                    name: organizerName,
                    avatar: organizerAvatar,
                    bio: organizer?.bio ?? null,
                  }}
                />
              </div>
            )}

            {pricing && (
              <div className="mb-6">
                <PricingWindow
                  pricing={pricing}
                  currency={tiers[0]?.currency ?? event.currency ?? 'NGN'}
                />
              </div>
            )}

            {event.description && (
              <section aria-label="About this event" className="mb-6 min-w-0">
                <h2 className="mb-2 text-lg font-bold text-slate-800">About this event</h2>
                {descriptionHtml ? (
                  <div
                    className="text-sm text-slate-600 break-words [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_a]:text-indigo-600 [&_a]:underline [&_a]:break-all [&_img]:max-w-full [&_img]:h-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_pre]:max-w-full [&_pre]:overflow-x-auto"
                    // Sanitized by the allowlist sanitizer above (no script,
                    // handlers, or unsafe URLs can survive it).
                    dangerouslySetInnerHTML={{ __html: descriptionHtml }}
                  />
                ) : (
                  <p className="text-sm text-slate-600 whitespace-pre-line break-words">
                    {event.description}
                  </p>
                )}
              </section>
            )}

            {/* Ticket tiers + buy path */}
            <section
              id="tickets"
              aria-label="Tickets"
              className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm mb-6 scroll-mt-24 sm:p-6"
            >
              <h2 className="text-lg font-bold text-slate-800 mb-4">Tickets</h2>
              {tiers.length === 0 ? (
                <p className="text-sm text-slate-500">
                  {hasEnded
                    ? 'This event has ended and tickets are no longer on sale.'
                    : 'No tickets are on sale for this event yet.'}
                </p>
              ) : (
                <ul className="space-y-4">
                  {tiers.map((tier) => {
                    const soldOut = tierSoldOut(tier);
                    const remaining = tierRemaining(tier);
                    const inCart = cartQuantityForTier(cart, event.id, tier.id);
                    const bounds = tierQuantityBounds(tier, inCart);
                    const quantity = clampQuantity(quantities[tier.id] ?? bounds.min, bounds);
                    const cannotBuy = hasEnded || soldOut || bounds.max < bounds.min;
                    const currency = tier.currency ?? event.currency ?? null;
                    const unit = tierUnit(tier);
                    const limit = tierLimitReason(tier, bounds, inCart);
                    const limitHint = limit
                      ? limit.kind === 'per-customer'
                        ? `Maximum ${limit.limit} ${limit.limit === 1 ? unit.singular : unit.plural} per customer${inCart ? ` (${inCart} already in your cart)` : ''}.`
                        : limit.kind === 'remaining'
                          ? `Only ${limit.limit} ${limit.limit === 1 ? unit.singular : unit.plural} left.`
                          : `Maximum ${limit.limit} ${limit.limit === 1 ? unit.singular : unit.plural} per order.`
                      : null;
                    return (
                      <li key={tier.id} className="min-w-0 [&_.ticket-tier-card]:min-w-0 [&_.ticket-tier-card__name]:break-words">
                        <TicketTierCard
                          tier={{ ...tier, currency, remaining, sold_out: soldOut }}
                          quantity={quantity}
                          onQuantityChange={(v) => {
                            const clamped = clampQuantity(v, bounds);
                            setQuantities((prev) => ({ ...prev, [tier.id]: clamped }));
                            setClampMessages((prev) => ({
                              ...prev,
                              [tier.id]: Number(v) !== clamped
                                ? (Number(v) > bounds.max && limitHint
                                    ? limitHint
                                    : `Minimum ${bounds.min} ${bounds.min === 1 ? unit.singular : unit.plural} per order.`)
                                : null,
                            }));
                          }}
                          unitSingular={unit.singular}
                          unitPlural={unit.plural}
                          unitNote={unit.singular === 'table'
                            ? `Price is per table${unit.seatsPerUnit ? ` · each table seats ${unit.seatsPerUnit}` : ''} — quantity is number of tables, not seats.`
                            : null}
                          quantityMessage={clampMessages[tier.id] ?? limitHint}
                          minQuantity={bounds.min}
                          maxQuantity={bounds.max}
                          selectLabel="Add to cart"
                          inCartCount={inCart}
                          disabledReason={
                            cannotBuy
                              ? hasEnded
                                ? 'This event has ended.'
                                : soldOut
                                  ? 'This ticket tier is sold out.'
                                  : inCart > 0 && tier.max_per_customer != null && inCart >= tier.max_per_customer
                                  ? 'You already have the maximum allowed for this tier in your cart.'
                                  : 'Not enough tickets remaining for the minimum purchase.'
                              : null
                          }
                          onSelect={() => handleAddToCart(tier, quantity)}
                          footer={
                            addedTierId === tier.id ? (
                              <div
                                role="status"
                                className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800"
                              >
                                <span>Added to your cart.</span>
                                <Link to="/cart" className="inline-flex min-h-[44px] items-center font-semibold underline">View cart</Link>
                                {!authLoading && (user ? (
                                  <Link to="/checkout" className="inline-flex min-h-[44px] items-center font-semibold underline">Go to checkout</Link>
                                ) : (
                                  <Link to="/login" state={{ from: '/checkout' }} className="inline-flex min-h-[44px] items-center font-semibold underline">
                                    Sign in to check out
                                  </Link>
                                ))}
                                {!authLoading && !user && (
                                  <span className="text-green-700">
                                    Your cart is saved on this device while you sign in.
                                  </span>
                                )}
                              </div>
                            ) : null
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Related events: section stays mounted through
                loading/empty/error so it never flashes then vanishes. */}
            <section aria-label="Related events" className="mt-8 pt-8 border-t border-slate-200">
              <h2 className="text-xl font-bold text-slate-800 mb-4">You Might Also Like</h2>
              {isLoadingRelated && relatedEvents.length === 0 ? (
                <div aria-busy="true" role="status" aria-label="Loading related events"
                  className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-40 animate-pulse rounded-xl bg-slate-200" />
                  ))}
                  <span className="sr-only">Loading related events…</span>
                </div>
              ) : relatedEvents.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {relatedEvents.map((related) => {
                    const relatedPrice =
                      related.min_price ??
                      related.ticket_price ??
                      tierUnitPrice(related.ticket_tiers?.[0]);
                    const relatedCurrency =
                      related.currency ?? related.ticket_tiers?.[0]?.currency ?? null;
                    const relatedImage = eventImage(related);
                    const relatedStart = formatEventDateTime(
                      eventStart(related),
                      related.timezone,
                    );
                    return (
                      <Link
                        key={related.id}
                        to={`/events/${related.id}`}
                        className="block bg-white rounded-xl border border-slate-200 hover:border-indigo-200 transition-colors overflow-hidden"
                      >
                        {relatedImage && (
                          <img src={relatedImage} alt="" className="h-32 w-full object-cover" loading="lazy" />
                        )}
                        <div className="p-4">
                          <h3 className="mb-1 break-words text-sm font-medium text-slate-800">
                            {eventTitle(related)}
                          </h3>
                          {relatedStart && <p className="text-xs text-slate-500">{relatedStart}</p>}
                          {relatedPrice != null && (
                            <p className="text-xs font-medium text-indigo-600 mt-1">
                              {related.is_free || Number(relatedPrice) === 0
                                ? 'Free'
                                : `from ${formatMoney(relatedPrice, relatedCurrency)}`}
                            </p>
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              ) : relatedError ? (
                <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500">
                  <p>Could not load related events.</p>
                  <button type="button" onClick={() => void refetchRelated()}
                    className="inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-2">
                    Retry
                  </button>
                </div>
              ) : (
                <p className="text-sm text-slate-500">No related events yet — check back soon.</p>
              )}
            </section>

            {/* Sticky buy bar: only claims availability the tiers support. */}
            <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-0 z-40 -mx-4 mt-8 border-t border-slate-200 bg-white/95 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1 text-[13px] leading-snug sm:text-sm">
                  <p className="truncate font-semibold text-slate-900">{eventTitle(event)}</p>
                  <p className="break-words text-slate-500">
                    {!canBuy
                      ? ticketsStateLabel
                      : [
                          fromPriceLabel,
                          ticketsRemaining !== null && ticketsRemaining > 0
                            ? `${ticketsRemaining.toLocaleString()} tickets remaining`
                            : null,
                        ].filter(Boolean).join(' · ') || 'Tickets available'}
                  </p>
                </div>
                {canBuy ? (
                  <a href="#tickets"
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById('tickets')?.scrollIntoView({ behavior: 'smooth' });
                    }}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 sm:px-5">
                    Buy Tickets
                  </a>
                ) : (
                  <span
                    aria-disabled="true"
                    className="inline-flex min-h-[44px] shrink-0 cursor-not-allowed items-center justify-center rounded-xl bg-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-600"
                  >
                    {hasEnded ? 'Event ended' : tiers.length === 0 ? 'Not on sale yet' : 'Sold out'}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      <WishlistSignInModal
        open={wishlistModalOpen}
        eventTitle={event ? eventTitle(event) : undefined}
        onClose={() => { clearPendingWishlist(); setWishlistModalOpen(false); }}
      />
    </div>
  );
};

export default EventDetailPage;
