import { api } from '../../lib/api';

/**
 * Canonical favorites contract (shared client baseURL ends in /api):
 *   GET    /favorites?page&per_page -> { data, meta }
 *   GET    /favorites/ids           -> { data: { ids: [...] } }
 *   POST   /favorites { event_id }
 *   DELETE /favorites/{eventId}
 * The ids endpoint returns every favorite id, so browse/detail heart
 * state stays correct beyond the first page of the list endpoint.
 */

export async function fetchFavoriteIds() {
  const res = await api.get('/favorites/ids');
  const ids = res.data?.data?.ids ?? res.data?.ids ?? [];
  return new Set((Array.isArray(ids) ? ids : []).map(Number));
}

export async function fetchFavorites({ page = 1, perPage = 12 } = {}) {
  const res = await api.get('/favorites', { params: { page, per_page: perPage } });
  const rows = res.data?.data ?? res.data ?? [];
  const meta = res.data?.meta ?? {};
  return {
    items: Array.isArray(rows) ? rows : [],
    currentPage: Number(meta.current_page ?? page),
    lastPage: Number(meta.last_page ?? 1),
    total: Number(meta.total ?? (Array.isArray(rows) ? rows.length : 0)),
  };
}

export function favoriteEventOf(row) {
  return row?.event && typeof row.event === 'object' ? row.event : row;
}

export function favoriteEventIdOf(row) {
  const event = favoriteEventOf(row);
  return row?.event_id ?? event?.id ?? row?.id;
}
