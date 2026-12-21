import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { useCartContext } from '../../../features/checkout/context/CartContext';
import { toast } from '@/lib/toast';
import Breadcrumb from '../components/Breadcrumb';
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
  formatMoney,
  tierQuantityBounds,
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
    const title = `${eventTitle(event)} | Eventiq`;
    const description = (event.description || `Get tickets for ${eventTitle(event)} on Eventiq.`)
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
  const { user } = useAuthContext();
  const { cart, addToCart } = useCartContext();

  const [quantities, setQuantities] = useState({});
  const [addedTierId, setAddedTierId] = useState(null);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [wishlistModalOpen, setWishlistModalOpen] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);

  // PRD 217: discovery hooks own detail/related/pricing fetching+caching.
  const detail = useEventDetail(eventId);
  const event = detail.event && detail.event.id != null ? detail.event : null;
  const status = detail.isLoading && !event
    ? 'loading'
    : detail.error
      ? (detail.error?.response?.status === 404 ? 'not-found' : 'error')
      : event ? 'ready' : detail.isLoading ? 'loading' : 'not-found';
  const { related: relatedEvents, isLoading: isLoadingRelated, error: relatedError } =
    useRelatedEvents(status === 'ready' ? eventId : null, 4);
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
  }, [eventId]);

  useEffect(() => {
    if (reloadCount > 0) void detail.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadCount]);

  useEffect(() => {
    if (relatedError) toast.error('Could not load related events. Please try again later.');
  }, [relatedError]);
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
    const shareData = {
      title: eventTitle(event),
      text: event.description || `Check out ${eventTitle(event)} on Eventiq`,
      url: window.location.href,
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
      } else {
        await navigator.clipboard.writeText(shareData.url);
        toast.success('Link copied to clipboard');
      }
    } catch {
      // User dismissed the share sheet; nothing to report.
    }
  };

  const category = event ? eventCategory(event) : null;
  const organizer =
    event?.organizer && typeof event.organizer === 'object' ? event.organizer : null;
  const organizerName = organizer?.name || organizer?.displayName || null;
  const organizerAvatar = organizer?.avatar || organizer?.avatarUrl || null;
  const startLabel = event ? formatEventDateTime(eventStart(event), event.timezone) : null;
  const endLabel = event ? formatEventDateTime(eventEnd(event), event.timezone) : null;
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

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-4xl mx-auto px-4 py-8">
        <Breadcrumb
          items={[{ label: 'Events', href: '/events' }]}
          currentItem={{ label: event ? eventTitle(event) : `Event #${eventId}` }}
          separator=">"
        />

        <div className="mb-4 text-sm text-slate-500">
          <Link
            to={
              typeof location.state?.fromCalendar === 'string' &&
              /^\/events\/calendar(\?|$)/.test(location.state.fromCalendar)
                ? location.state.fromCalendar
                : '/events/calendar'
            }
            className="font-medium text-indigo-600 underline"
          >
            ← Back to Calendar
          </Link>
          <span className="mx-2">|</span>
          <Link to="/events" className="font-medium text-indigo-600 underline">
            ← Back to Events
          </Link>
        </div>

        {status === 'loading' && <DetailSkeleton />}

        {status === 'not-found' && (
          <div className="text-center py-12">
            <h1 className="text-xl font-bold text-slate-900">Event Not Found</h1>
            <p className="text-slate-500">Event no longer available.</p>
            <Link
              to="/events"
              className="mt-4 inline-block px-4 py-2 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700"
            >
              Go to Event Browse
            </Link>
          </div>
        )}

        {status === 'error' && (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center">
            <h1 className="text-xl font-bold text-slate-900">Couldn’t load this event</h1>
            <p className="mt-1 text-sm text-red-600">
              Please check your connection and try again.
            </p>
            <button
              type="button"
              onClick={() => setReloadCount((count) => count + 1)}
              className="mt-4 px-4 py-2 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700"
            >
              Retry
            </button>
          </div>
        )}

        {status === 'ready' && event && (
          <div>
            {image && (
              <img
                src={image}
                alt={eventTitle(event)}
                className="mb-6 h-64 w-full rounded-xl object-cover"
              />
            )}

            <div className="mb-2 flex flex-wrap items-center gap-2">
              {category && (
                <Link
                  to={`/events?category=${encodeURIComponent(category.slug)}`}
                  className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                >
                  {category.name}
                </Link>
              )}
              {allSoldOut && (
                <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-700">
                  Sold out
                </span>
              )}
            </div>

            <h1 className="text-3xl font-bold text-slate-900 mb-4 break-words">{eventTitle(event)}</h1>

            <dl className="mb-6 space-y-2 text-sm text-slate-600">
              {startLabel && (
                <div className="flex gap-2">
                  <dt className="shrink-0 font-semibold text-slate-800">When</dt>
                  <dd className="min-w-0 break-words">
                    {startLabel}
                    {endLabel && endLabel !== startLabel ? ` – ${endLabel}` : ''}
                    {event.timezone ? ` (${event.timezone})` : ''}
                  </dd>
                </div>
              )}
              {venue && (
                <div className="flex gap-2">
                  <dt className="shrink-0 font-semibold text-slate-800">Where</dt>
                  <dd className="min-w-0 break-words">
                    {venue}
                    {venueAddress && venueAddress !== venue ? `, ${venueAddress}` : ''}
                  </dd>
                </div>
              )}
              {(capacity !== null || ticketsRemaining !== null) && (
                <div className="flex gap-2">
                  <dt className="shrink-0 font-semibold text-slate-800">Capacity</dt>
                  <dd className="min-w-0 break-words">
                    {capacity !== null ? `${capacity.toLocaleString()} attendees` : ''}
                    {capacity !== null && ticketsRemaining !== null ? ' · ' : ''}
                    {ticketsRemaining !== null
                      ? (ticketsRemaining > 0
                        ? `${ticketsRemaining.toLocaleString()} tickets remaining`
                        : 'Sold out')
                      : ''}
                  </dd>
                </div>
              )}
            </dl>

            {venue && (
              <section aria-label="Venue" className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
                <h2 className="mb-2 text-lg font-bold text-slate-800">Venue</h2>
                <p className="break-words text-sm font-medium text-slate-800">{venue}</p>
                {venueAddress && venueAddress !== venue && (
                  <p className="mt-1 break-words text-sm text-slate-600">{venueAddress}</p>
                )}
                {directionsUrl && (
                  <a href={directionsUrl} target="_blank" rel="noreferrer"
                    className="mt-3 inline-block rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700">
                    Get directions
                  </a>
                )}
              </section>
            )}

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

            {event.description && (descriptionHtml ? (
              <div
                className="text-sm text-slate-600 mb-6 break-words [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_a]:text-indigo-600 [&_a]:underline [&_a]:break-all [&_img]:max-w-full [&_img]:h-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_pre]:max-w-full [&_pre]:overflow-x-auto"
                // Sanitized by the allowlist sanitizer above (no script,
                // handlers, or unsafe URLs can survive it).
                dangerouslySetInnerHTML={{ __html: descriptionHtml }}
              />
            ) : (
              <p className="text-sm text-slate-600 mb-6 whitespace-pre-line break-words">
                {event.description}
              </p>
            ))}

            <div className="mb-6 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleShare}
                className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition"
              >
                Share
              </button>
              <button
                type="button"
                onClick={handleFavorite}
                disabled={favoriteBusy}
                aria-pressed={isFavorite}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:border-red-300 hover:text-red-600 disabled:opacity-50"
              >
                {isFavorite ? '♥ Saved to favorites' : '♡ Save to favorites'}
              </button>
            </div>

            {/* Ticket tiers + buy path */}
            <section
              id="tickets"
              aria-label="Tickets"
              className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm mb-6 sm:p-6"
            >
              <h2 className="text-lg font-bold text-slate-800 mb-4">Tickets</h2>
              {tiers.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No ticket tiers available for this event.
                </p>
              ) : (
                <ul className="space-y-4">
                  {tiers.map((tier) => {
                    const soldOut = tierSoldOut(tier);
                    const remaining = tierRemaining(tier);
                    const inCart = cartQuantityForTier(cart, event.id, tier.id);
                    const bounds = tierQuantityBounds(tier, inCart);
                    const quantity = clampQuantity(quantities[tier.id] ?? bounds.min, bounds);
                    const cannotBuy = soldOut || bounds.max < bounds.min;
                    const currency = tier.currency ?? event.currency ?? null;
                    return (
                      <li key={tier.id} className="min-w-0 rounded-lg border border-slate-200 p-3 sm:p-4 [&_.ticket-tier-card]:min-w-0 [&_.ticket-tier-card__name]:break-words">
                        <TicketTierCard
                          tier={{ ...tier, currency, remaining, sold_out: soldOut }}
                          quantity={quantity}
                          onQuantityChange={(v) =>
                            setQuantities((prev) => ({ ...prev, [tier.id]: clampQuantity(v, bounds) }))
                          }
                          minQuantity={bounds.min}
                          maxQuantity={bounds.max}
                          selectLabel="Add to cart"
                          inCartCount={inCart}
                          disabledReason={
                            cannotBuy
                              ? soldOut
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
                                <Link to="/cart" className="font-semibold underline">View cart</Link>
                                {user ? (
                                  <Link to="/checkout" className="font-semibold underline">Go to checkout</Link>
                                ) : (
                                  <Link to="/login" state={{ from: '/checkout' }} className="font-semibold underline">
                                    Sign in to check out
                                  </Link>
                                )}
                                {!user && (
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

            {/* Related events */}
            {isLoadingRelated ? (
              <p className="text-sm text-slate-400">Loading related events…</p>
            ) : relatedEvents.length > 0 ? (
              <section
                aria-label="Related events"
                className="mt-8 pt-8 border-t border-slate-200"
              >
                <h2 className="text-xl font-bold text-slate-800 mb-4">You Might Also Like</h2>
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
                          <img
                            src={relatedImage}
                            alt=""
                            className="h-32 w-full object-cover"
                            loading="lazy"
                          />
                        )}
                        <div className="p-4">
                          <h3 className="mb-1 break-words text-sm font-medium text-slate-800">
                            {eventTitle(related)}
                          </h3>
                          {relatedStart && (
                            <p className="text-xs text-slate-500">{relatedStart}</p>
                          )}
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
              </section>
            ) : null}

            {/* Step 199: sticky Buy Tickets bar */}
            <div className="sticky bottom-0 z-40 -mx-4 mt-8 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 text-sm">
                  <p className="truncate font-semibold text-slate-900">{eventTitle(event)}</p>
                  <p className="text-slate-500">
                    {allSoldOut
                      ? 'Sold out'
                      : ticketsRemaining !== null
                        ? `${ticketsRemaining.toLocaleString()} tickets remaining`
                        : 'Tickets available'}
                  </p>
                </div>
                <a href="#tickets"
                  aria-disabled={allSoldOut || undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById('tickets')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`shrink-0 rounded-lg px-5 py-2.5 text-sm font-semibold text-white ${allSoldOut ? 'pointer-events-none bg-slate-400' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
                  {allSoldOut ? 'Sold Out' : 'Buy Tickets'}
                </a>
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
