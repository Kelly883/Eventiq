import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, showToast } from '../../lib/api';
import { favoriteEventIdOf, favoriteEventOf, fetchFavorites } from './favoritesApi';
import { formatUserDate } from '../../lib/userPreferences';
import { eventPath } from '../events/utils/eventUrl';

const PER_PAGE = 12;

const HEART_PATH =
  'M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z';

const HeartIcon = ({ className = 'h-5 w-5', filled = false }) => (
  <svg
    viewBox="0 0 24 24"
    className={className}
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={HEART_PATH} />
  </svg>
);

const parseDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatWhen = (event) => {
  const value = event?.start_datetime || event?.startDatetime || event?.starts_at || event?.startsAt || event?.start_date;
  if (!value) return 'Date TBA';
  // Event-zone wall time via the shared formatter, matching the
  // event page; never echo a raw/unparseable backend string.
  const formatted = formatUserDate(value, { withTime: true, timeZone: event?.timezone });
  return formatted === '—' ? 'Date TBA' : formatted;
};

/** Ended only from real payload dates: end when present, else start. */
const hasEnded = (event, now = Date.now()) => {
  const end = parseDate(event?.end_datetime || event?.ends_at || event?.end_date);
  const start = parseDate(event?.start_datetime || event?.starts_at || event?.start_date);
  const reference = end || start;
  return reference !== null && reference.getTime() < now;
};

/**
 * Cheapest published tier price from the real payload. Currency comes
 * from the tier; without one the bare amount renders rather than an
 * invented currency (same rule as EventCard). No tiers -> no price.
 */
const fromPriceLabel = (event) => {
  const tiers = Array.isArray(event?.ticket_tiers) ? event.ticket_tiers : [];
  // Effective price (pricing window / early bird) is what checkout
  // charges; base price alone disagreed with the event page.
  const priced = tiers
    .map((tier) => ({
      amount: Number(tier?.effective_price ?? tier?.effectivePrice ?? tier?.price),
      currency: tier?.currency ? String(tier.currency).toUpperCase() : null,
    }))
    .filter((tier) => Number.isFinite(tier.amount));
  if (priced.length === 0) return null;
  const symbolFor = (currency) =>
    ({ NGN: '₦', USD: '$', EUR: '€', GBP: '£', GHS: '₵', KES: 'KSh', ZAR: 'R' }[currency] ??
      `${currency} `);
  const formatAmount = (amount) =>
    amount.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  // Cheapest per currency; amounts in different currencies are never
  // compared or summed against each other.
  const minima = new Map();
  for (const tier of priced) {
    const key = tier.currency ?? '';
    if (!minima.has(key) || tier.amount < minima.get(key).amount) minima.set(key, tier);
  }
  const parts = [...minima.values()].map((tier) =>
    tier.currency ? `${symbolFor(tier.currency)}${formatAmount(tier.amount)}` : formatAmount(tier.amount),
  );
  return `From ${parts.join(' · ')}`;
};

const organizerNameOf = (event) => {
  const organizer = event?.organizer;
  if (typeof organizer === 'string') return organizer || null;
  if (organizer && typeof organizer === 'object') {
    return organizer.displayName || organizer.name || null;
  }
  return null;
};

const savedLabelOf = (row) => {
  const saved = parseDate(row?.created_at);
  if (!saved) return null;
  return `Saved ${saved.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })}`;
};

const FavoriteCard = ({ row, removing, onRemove }) => {
  const event = favoriteEventOf(row) || {};
  const eventId = favoriteEventIdOf(row);
  const title = event.title || event.name || `Event #${eventId}`;
  const image = event.banner_image_url || event.image_url || event.image;
  const [imageFailed, setImageFailed] = useState(false);
  const category = typeof event.category === 'string' && event.category ? event.category : null;
  const priceLabel = fromPriceLabel(event);
  const organizerName = organizerNameOf(event);
  const organizerAvatar =
    event.organizer && typeof event.organizer === 'object'
      ? event.organizer.avatarUrl || event.organizer.avatar || null
      : null;
  const savedLabel = savedLabelOf(row);
  const ended = hasEnded(event);
  const venue = event.venue_name || event.venue;

  return (
    <li className="relative flex gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
      {image && !imageFailed ? (
        <img
          src={image}
          alt=""
          loading="lazy"
          onError={() => setImageFailed(true)}
          className="h-24 w-24 flex-shrink-0 rounded-xl object-cover sm:h-28 sm:w-28"
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex h-24 w-24 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-100 via-violet-100 to-rose-100 text-rose-500 sm:h-28 sm:w-28"
        >
          <HeartIcon className="h-9 w-9" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-1.5">
          {category && (
            <span className="max-w-full truncate rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold capitalize text-indigo-700">
              {category}
            </span>
          )}
          {ended && (
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-white">
              Ended
            </span>
          )}
          {priceLabel && (
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
              {priceLabel}
            </span>
          )}
        </div>
        {/* Stretched link: the whole card opens the event, while the
            Remove button below stays a separate, valid target. */}
        <Link
          to={eventPath({ ...event, id: eventId })}
          aria-label={`View ${title}`}
          className={`mt-1.5 break-words font-semibold text-slate-900 after:absolute after:inset-0 hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            removing ? 'pointer-events-none' : ''
          }`}
        >
          {title}
        </Link>
        <p className="mt-1 text-sm text-slate-600">{formatWhen(event)}</p>
        {venue && <p className="break-words text-sm text-slate-500">{venue}</p>}
        {organizerName && (
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-600">
            {organizerAvatar ? (
              <img src={organizerAvatar} alt="" loading="lazy" className="h-5 w-5 rounded-full object-cover" />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700"
              >
                {organizerName.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="break-words">{organizerName}</span>
          </p>
        )}
        {savedLabel && <p className="mt-1 text-xs text-slate-500">{savedLabel}</p>}
        <div className="mt-auto pt-3">
          <button
            type="button"
            onClick={() => onRemove(row)}
            disabled={removing}
            aria-label={`Remove ${title} from favorites`}
            className="relative z-10 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <HeartIcon className="h-4 w-4" filled />
            {removing ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </li>
  );
};

/**
 * Saved-events list (/favorites): gradient hero with the real
 * meta.total, paginated cards, per-item removal that stays visible
 * (disabled, "Removing…") until the DELETE resolves — no optimistic
 * disappearance, and the hero total decrements on success so it never
 * goes stale. Failure keeps the card with feedback.
 */
const FavoritesPage = () => {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(null);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [removingIds, setRemovingIds] = useState(() => new Set());
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchFavorites({ page, perPage: PER_PAGE });
      if (seq !== loadSeqRef.current) return;
      setItems(result.items);
      setTotal(result.total);
      setLastPage(Math.max(1, result.lastPage));
    } catch {
      if (seq === loadSeqRef.current) setError('Could not load your favorites. Please try again.');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);

  const unfavorite = async (row) => {
    const eventId = favoriteEventIdOf(row);
    if (eventId == null || removingIds.has(eventId)) return;
    setRemovingIds((prev) => new Set(prev).add(eventId));
    try {
      await api.delete(`/favorites/${eventId}`);
      const remainingOnPage = items.filter((r) => favoriteEventIdOf(r) !== eventId);
      setItems(remainingOnPage);
      // Keep the hero total / pagination honest without a refetch.
      if (total !== null) {
        const nextTotal = Math.max(0, total - 1);
        setTotal(nextTotal);
        setLastPage(Math.max(1, Math.ceil(nextTotal / PER_PAGE)));
      }
      showToast('Removed from favorites', '', 'success');
      // If this emptied a later page, step back so the user is not
      // stranded on a blank page.
      if (remainingOnPage.length === 0 && page > 1) setPage((p) => p - 1);
    } catch {
      showToast('Could not remove favorite', 'Please try again.', 'error');
    } finally {
      setRemovingIds((prev) => {
        const next = new Set(prev);
        next.delete(eventId);
        return next;
      });
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl overflow-x-clip p-4 pb-24 sm:p-6 sm:pb-24 md:p-10 md:pb-10">
      <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Favorites</h1>
            <p className="mt-1 text-sm text-white/85">Events you have saved for later.</p>
          </div>
          <Link
            to="/events"
            className="inline-flex min-h-[44px] shrink-0 items-center rounded-xl bg-white px-4 py-2 text-sm font-semibold text-indigo-700 shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            Browse Events
          </Link>
        </div>
        <dl className="mt-5" aria-label="Favorite counts">
          <div className="inline-block min-w-[7.5rem] rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
            <dd className="text-xl font-extrabold leading-none sm:text-2xl">
              {total === null ? '—' : total}
            </dd>
            <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">
              Saved events
            </dt>
          </div>
        </dl>
      </section>

      {loading ? (
        <div aria-busy="true">
          <p role="status" className="sr-only">
            Loading favorites…
          </p>
          <ul className="grid gap-4 md:grid-cols-2" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <li
                key={i}
                className="flex gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="h-24 w-24 flex-shrink-0 animate-pulse rounded-xl bg-slate-100 sm:h-28 sm:w-28" />
                <div className="min-w-0 flex-1 space-y-2 py-1">
                  <div className="h-3.5 w-1/3 animate-pulse rounded bg-slate-100" />
                  <div className="h-4 w-4/5 animate-pulse rounded bg-slate-100" />
                  <div className="h-3.5 w-3/5 animate-pulse rounded bg-slate-100" />
                  <div className="h-3.5 w-2/5 animate-pulse rounded bg-slate-100" />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : error ? (
        <div
          className="rounded-2xl border border-red-200 bg-red-50 p-5 text-center shadow-sm sm:p-8"
          role="alert"
        >
          <p className="font-semibold text-red-800">Favorites unavailable</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-red-700">{error}</p>
          <button
            type="button"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            onClick={load}
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
          <span
            aria-hidden="true"
            className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-500"
          >
            <HeartIcon className="h-7 w-7" />
          </span>
          <p className="mt-4 font-semibold text-slate-800">No favorites yet</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-slate-500">
            Tap the heart on any event to save it here.
          </p>
          <Link
            to="/events"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            Browse Events
          </Link>
        </div>
      ) : (
        <>
          <ul className="grid gap-4 md:grid-cols-2">
            {items.map((row) => (
              <FavoriteCard
                key={row.id ?? favoriteEventIdOf(row)}
                row={row}
                removing={removingIds.has(favoriteEventIdOf(row))}
                onRemove={unfavorite}
              />
            ))}
          </ul>

          {lastPage > 1 && (
            <nav
              className="mt-4 flex flex-wrap items-center justify-between gap-2"
              aria-label="Favorites pages"
            >
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous
              </button>
              <span className="text-sm text-slate-500">
                Page {page} of {lastPage}
              </span>
              <button
                type="button"
                disabled={page >= lastPage}
                onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
};

export default FavoritesPage;
