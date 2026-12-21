import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, showToast } from '../../lib/api';
import { favoriteEventIdOf, favoriteEventOf, fetchFavorites } from './favoritesApi';

const PER_PAGE = 12;

const formatWhen = (event) => {
  const value = event?.starts_at || event?.start_datetime || event?.start_date;
  if (!value) return 'Date TBA';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};

/**
 * Saved-events list (/favorites): paginated, unfavorite in place with
 * rollback + feedback on failure, empty/error states.
 */
const FavoritesPage = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [removingId, setRemovingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchFavorites({ page, perPage: PER_PAGE });
      setItems(result.items);
      setLastPage(Math.max(1, result.lastPage));
    } catch {
      setError('Could not load your favorites. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);

  const unfavorite = async (row) => {
    const eventId = favoriteEventIdOf(row);
    if (eventId == null || removingId != null) return;
    const previous = items;
    setRemovingId(eventId);
    setItems((prev) => prev.filter((r) => favoriteEventIdOf(r) !== eventId));
    try {
      await api.delete(`/favorites/${eventId}`);
      showToast('Removed from favorites', '', 'success');
      // If this emptied a later page, step back so the user is not
      // stranded on a blank page.
      if (previous.length === 1 && page > 1) setPage((p) => p - 1);
    } catch {
      setItems(previous);
      showToast('Could not remove favorite', 'Please try again.', 'error');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6 md:p-10">
      <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Favorites</h1>
      <p className="mt-1 text-sm text-slate-600">Events you have saved for later.</p>

      <div className="mt-6">
        {loading ? (
          <div className="space-y-3" aria-busy="true">
            <p className="text-sm text-slate-500">Loading favorites…</p>
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" aria-hidden="true" />
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" aria-hidden="true" />
          </div>
        ) : error ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
            {error}{' '}
            <button type="button" className="font-semibold underline" onClick={load}>
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
            <p className="font-semibold text-slate-800">No favorites yet</p>
            <p className="mt-1 text-sm text-slate-500">
              Tap the heart on any event to save it here.
            </p>
            <Link
              to="/events"
              className="mt-4 inline-flex rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Browse events
            </Link>
          </div>
        ) : (
          <>
            <ul className="grid gap-4 md:grid-cols-2">
              {items.map((row) => {
                const event = favoriteEventOf(row) || {};
                const eventId = favoriteEventIdOf(row);
                const title = event.title || event.name || `Event #${eventId}`;
                const image = event.banner_image_url || event.image_url || event.image;
                return (
                  <li
                    key={row.id ?? eventId}
                    className="flex gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
                  >
                    {image && (
                      <img
                        src={image}
                        alt=""
                        className="h-20 w-20 flex-shrink-0 rounded-lg object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => navigate(`/events/${eventId}`)}
                        className="break-words text-left font-semibold text-slate-900 hover:text-indigo-700"
                      >
                        {title}
                      </button>
                      <p className="mt-1 text-sm text-slate-500">{formatWhen(event)}</p>
                      {(event.venue_name || event.venue) && (
                        <p className="break-words text-sm text-slate-500">{event.venue_name || event.venue}</p>
                      )}
                      {event.status && (
                        <span className="mt-2 inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium capitalize text-slate-700">
                          {event.status}
                        </span>
                      )}
                      <div className="mt-3">
                        <button
                          type="button"
                          onClick={() => unfavorite(row)}
                          disabled={removingId === eventId}
                          aria-label={`Remove ${title} from favorites`}
                          className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {removingId === eventId ? 'Removing…' : 'Remove from favorites'}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {lastPage > 1 && (
              <nav className="mt-4 flex flex-wrap items-center justify-between gap-2" aria-label="Favorites pages">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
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
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default FavoritesPage;
