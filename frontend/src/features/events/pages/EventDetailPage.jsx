import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { useCartContext } from '../../../features/checkout/context/CartContext';
import { toast } from '@/lib/toast';
import Breadcrumb from '../components/Breadcrumb';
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

  const [event, setEvent] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ready | not-found | error
  const [reloadCount, setReloadCount] = useState(0);
  const [relatedEvents, setRelatedEvents] = useState([]);
  const [isLoadingRelated, setIsLoadingRelated] = useState(false);
  const [quantities, setQuantities] = useState({});
  const [addedTierId, setAddedTierId] = useState(null);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setEvent(null);
    setAddedTierId(null);
    api
      .get(`/events/${eventId}`)
      .then((res) => {
        if (cancelled) return;
        const data = res.data?.data ?? res.data ?? null;
        if (!data || data.id == null) {
          setStatus('not-found');
          return;
        }
        setEvent(data);
        setStatus('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus(err?.response?.status === 404 ? 'not-found' : 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, reloadCount]);

  // Canonical related endpoint (the old call passed category/organizerId
  // params to a route that did not exist and always 404'd).
  useEffect(() => {
    if (status !== 'ready') return undefined;
    let cancelled = false;
    setIsLoadingRelated(true);
    api
      .get(`/events/${eventId}/related`, { params: { limit: 4 } })
      .then((res) => {
        if (!cancelled) setRelatedEvents(extractRows(res.data));
      })
      .catch(() => {
        if (!cancelled) setRelatedEvents([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingRelated(false);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, status]);

  // Favorite state (endpoint requires auth; guests get a login prompt).
  useEffect(() => {
    if (!user || status !== 'ready') return undefined;
    let cancelled = false;
    api
      .get('/favorites/ids')
      .then((res) => {
        if (cancelled) return;
        const ids = res.data?.data?.ids ?? res.data?.ids ?? [];
        setIsFavorite((Array.isArray(ids) ? ids : []).map(Number).includes(Number(eventId)));
      })
      .catch(() => {});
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
      navigate('/login', { state: { from: location.pathname } });
      return;
    }
    if (favoriteBusy) return;
    const next = !isFavorite;
    setIsFavorite(next);
    setFavoriteBusy(true);
    try {
      if (next) await api.post('/favorites', { event_id: event.id });
      else await api.delete(`/favorites/${event.id}`);
    } catch {
      setIsFavorite(!next);
      toast.error('Could not update your favorites. Please try again.');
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

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-4xl mx-auto px-4 py-8">
        <Breadcrumb
          items={[{ label: 'Events', href: '/events' }]}
          currentItem={{ label: event ? eventTitle(event) : `Event #${eventId}` }}
          separator=">"
        />

        <div className="mb-4 text-sm text-slate-500">
          <Link to="/events/calendar" className="font-medium text-indigo-600 underline">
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
            <p className="text-slate-500">The event you requested does not exist.</p>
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

            <h1 className="text-3xl font-bold text-slate-900 mb-4">{eventTitle(event)}</h1>

            <dl className="mb-6 space-y-2 text-sm text-slate-600">
              {startLabel && (
                <div className="flex gap-2">
                  <dt className="font-semibold text-slate-800">When</dt>
                  <dd>
                    {startLabel}
                    {endLabel && endLabel !== startLabel ? ` – ${endLabel}` : ''}
                    {event.timezone ? ` (${event.timezone})` : ''}
                  </dd>
                </div>
              )}
              {venue && (
                <div className="flex gap-2">
                  <dt className="font-semibold text-slate-800">Where</dt>
                  <dd>
                    {venue}
                    {venueAddress && venueAddress !== venue ? `, ${venueAddress}` : ''}
                  </dd>
                </div>
              )}
              {organizerName && (
                <div className="flex items-center gap-2">
                  <dt className="font-semibold text-slate-800">Organizer</dt>
                  <dd className="flex items-center gap-2">
                    {organizerAvatar && (
                      <img
                        src={organizerAvatar}
                        alt=""
                        className="h-6 w-6 rounded-full object-cover"
                      />
                    )}
                    {organizer?.id != null ? (
                      <Link
                        to={`/o/${organizer.id}`}
                        className="font-medium text-indigo-600 underline hover:text-indigo-800"
                      >
                        {organizerName}
                      </Link>
                    ) : (
                      <span>{organizerName}</span>
                    )}
                  </dd>
                </div>
              )}
            </dl>

            {event.description && (
              <p className="text-sm text-slate-600 mb-6 whitespace-pre-line">
                {event.description}
              </p>
            )}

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
              aria-label="Tickets"
              className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm mb-6"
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
                    const price = tierUnitPrice(tier);
                    const currency = tier.currency ?? event.currency ?? null;
                    const qtyInputId = `tier-${tier.id}-quantity`;
                    return (
                      <li key={tier.id} className="rounded-lg border border-slate-200 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <h3 className="font-semibold text-slate-800">
                              {tier.name || 'General Admission'}
                            </h3>
                            {tier.description && (
                              <p className="text-sm text-slate-500">{tier.description}</p>
                            )}
                            <p className="mt-1 text-sm text-slate-500">
                              {soldOut
                                ? 'Sold out'
                                : remaining != null
                                  ? `${remaining} ticket${remaining === 1 ? '' : 's'} remaining`
                                  : 'Tickets available'}
                              {tier.max_per_customer != null
                                ? ` · Max ${tier.max_per_customer} per customer`
                                : ''}
                              {inCart > 0 ? ` · ${inCart} already in your cart` : ''}
                            </p>
                          </div>
                          <p className="text-lg font-bold text-slate-900">
                            {price != null && price === 0
                              ? 'Free'
                              : formatMoney(price, currency)}
                          </p>
                        </div>

                        {cannotBuy ? (
                          <p className="mt-3 text-sm font-medium text-red-600">
                            {soldOut
                              ? 'This ticket tier is sold out.'
                              : inCart > 0 &&
                                  tier.max_per_customer != null &&
                                  inCart >= tier.max_per_customer
                                ? 'You already have the maximum allowed for this tier in your cart.'
                                : 'Not enough tickets remaining for the minimum purchase.'}
                          </p>
                        ) : (
                          <div className="mt-3 flex flex-wrap items-end gap-3">
                            <div>
                              <label
                                htmlFor={qtyInputId}
                                className="mb-1 block text-xs font-medium text-slate-600"
                              >
                                Quantity
                                {bounds.min > 1 ? ` (min ${bounds.min})` : ''}
                                {Number.isFinite(bounds.max) ? ` (max ${bounds.max})` : ''}
                              </label>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`Decrease quantity for ${tier.name || 'ticket'}`}
                                  disabled={quantity <= bounds.min}
                                  onClick={() =>
                                    setQuantities((prev) => ({
                                      ...prev,
                                      [tier.id]: clampQuantity(quantity - 1, bounds),
                                    }))
                                  }
                                  className="h-9 w-9 rounded border border-slate-300 disabled:opacity-40"
                                >
                                  −
                                </button>
                                <input
                                  id={qtyInputId}
                                  type="number"
                                  min={bounds.min}
                                  max={Number.isFinite(bounds.max) ? bounds.max : undefined}
                                  value={quantity}
                                  onChange={(e) =>
                                    setQuantities((prev) => ({
                                      ...prev,
                                      [tier.id]: clampQuantity(e.target.value, bounds),
                                    }))
                                  }
                                  className="h-9 w-16 rounded border border-slate-300 text-center"
                                />
                                <button
                                  type="button"
                                  aria-label={`Increase quantity for ${tier.name || 'ticket'}`}
                                  disabled={quantity >= bounds.max}
                                  onClick={() =>
                                    setQuantities((prev) => ({
                                      ...prev,
                                      [tier.id]: clampQuantity(quantity + 1, bounds),
                                    }))
                                  }
                                  className="h-9 w-9 rounded border border-slate-300 disabled:opacity-40"
                                >
                                  +
                                </button>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleAddToCart(tier, quantity)}
                              className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition"
                            >
                              Add to cart
                            </button>
                            {price != null && (
                              <p className="text-sm text-slate-500">
                                Total: {formatMoney(price * quantity, currency)}
                              </p>
                            )}
                          </div>
                        )}

                        {addedTierId === tier.id && (
                          <div
                            role="status"
                            className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800"
                          >
                            <span>Added to your cart.</span>
                            <Link to="/cart" className="font-semibold underline">
                              View cart
                            </Link>
                            {user ? (
                              <Link to="/checkout" className="font-semibold underline">
                                Go to checkout
                              </Link>
                            ) : (
                              <Link
                                to="/login"
                                state={{ from: '/checkout' }}
                                className="font-semibold underline"
                              >
                                Sign in to check out
                              </Link>
                            )}
                            {!user && (
                              <span className="text-green-700">
                                Your cart is saved on this device while you sign in.
                              </span>
                            )}
                          </div>
                        )}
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
                          <h3 className="text-sm font-medium text-slate-800 mb-1">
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
          </div>
        )}
      </div>
    </div>
  );
};

export default EventDetailPage;
