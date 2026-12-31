import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { extractRows, parsePaginationMeta } from '../utils/publicEvent.js';

/**
 * PRD step 217 — discovery server state.
 * Canonical endpoints are the /events/public/* aliases (same controller
 * and visibility rules as /events*). When the app QueryClientProvider is
 * present (production), fetches go through TanStack Query's cache
 * (fetchQuery/fetchInfiniteQuery: dedupe, staleTime, gc); isolated
 * component tests without a provider fall back to the same api calls
 * uncached rather than crashing. Client UI state lives in useEventStore.
 * EventBrowsePage mirrors URL filters into the store + reads wishlist,
 * SearchBar uses useEventSearch, EventDetailPage uses
 * useEventDetail/useEventPricing/useRelatedEvents.
 */

function useCachedQuery({ queryKey, queryFn, enabled = true, staleTime = 30000, refetchInterval }) {
  const client = useContext(QueryClientContext);
  const keyJson = JSON.stringify(queryKey);
  const [state, setState] = useState({ data: undefined, error: null, isLoading: enabled, isFetching: false });
  const seqRef = useRef(0);
  const fnRef = useRef(queryFn);
  fnRef.current = queryFn;

  const run = useCallback(async () => {
    if (!enabled) { setState((s) => ({ ...s, isLoading: false })); return undefined; }
    const seq = ++seqRef.current;
    setState((s) => ({ ...s, isFetching: true, isLoading: s.data === undefined }));
    try {
      const data = client
        ? await client.fetchQuery({ queryKey: JSON.parse(keyJson), queryFn: () => fnRef.current(), staleTime })
        : await fnRef.current();
      if (seq === seqRef.current) setState({ data, error: null, isLoading: false, isFetching: false });
      return data;
    } catch (error) {
      if (seq === seqRef.current) setState((s) => ({ ...s, error, isLoading: false, isFetching: false }));
      return undefined;
    }
  }, [client, enabled, keyJson, staleTime]);

  useEffect(() => { void run(); }, [run]);
  useEffect(() => {
    if (!enabled || !refetchInterval) return undefined;
    const t = setInterval(() => { if (!document.hidden) void run(); }, refetchInterval);
    return () => clearInterval(t);
  }, [enabled, refetchInterval, run]);

  return { ...state, isError: Boolean(state.error), refetch: run };
}

/** Finding #89 (2026-12-30): retained-page cap for append lists.
 * Without it, scrolling loaded unbounded pages into memory and the
 * 30s poll re-fetched every one of them in parallel. */
export const MAX_DISCOVERY_PAGES = 20;

function useAppendList(url, params, keyParts, enabled = true) {
  const client = useContext(QueryClientContext);
  const paramsJson = JSON.stringify(params);
  const keyPartsJson = JSON.stringify(keyParts);
  const [pages, setPages] = useState([]);
  const [error, setError] = useState(null);
  const [isLoading, setIsLoading] = useState(enabled);
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);
  const seqRef = useRef(0);
  const pagesRef = useRef([]);
  pagesRef.current = pages;

  const fetchPage = useCallback(async (page) => {
    const queryFn = async () => {
      const res = await api.get(url, { params: { ...JSON.parse(paramsJson), page } });
      const rows = extractRows(res.data);
      return { rows, meta: parsePaginationMeta(res.data, rows.length) };
    };
    return client
      ? client.fetchQuery({ queryKey: [...JSON.parse(keyPartsJson), paramsJson, page], queryFn, staleTime: 30000 })
      : queryFn();
  }, [client, keyPartsJson, paramsJson, url]);

  const loadFirst = useCallback(async () => {
    if (!enabled) { setIsLoading(false); return; }
    const seq = ++seqRef.current;
    setIsLoading(true);
    try {
      const first = await fetchPage(1);
      if (seq === seqRef.current) { setPages([first]); setError(null); }
    } catch (e) {
      if (seq === seqRef.current) setError(e);
    } finally {
      if (seq === seqRef.current) setIsLoading(false);
    }
  }, [enabled, fetchPage]);

  useEffect(() => { void loadFirst(); }, [loadFirst]);
  // 30s availability poll (finding #89): refresh only the first page
  // — re-fetching every loaded page in parallel made request volume
  // proportional to pages loaded x open tabs. Later pages keep their
  // last-good rows; a tick is skipped while a poll is in flight.
  const pollInFlightRef = useRef(false);
  useEffect(() => {
    if (!enabled) return undefined;
    const t = setInterval(async () => {
      if (document.hidden || pollInFlightRef.current) return;
      if (pagesRef.current.length === 0) return;
      pollInFlightRef.current = true;
      try {
        const freshFirst = await fetchPage(1);
        setPages((prev) => (prev.length === 0 ? prev : [freshFirst, ...prev.slice(1)]));
      } catch { /* keep last good pages */ } finally {
        pollInFlightRef.current = false;
      }
    }, 30000);
    return () => clearInterval(t);
  }, [enabled, fetchPage]);

  const lastMeta = pages[pages.length - 1]?.meta ?? null;
  const hasNextPage = Boolean(
    lastMeta && lastMeta.currentPage < lastMeta.lastPage && pages.length < MAX_DISCOVERY_PAGES,
  );
  const fetchNextPage = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    setIsFetchingNextPage(true);
    try {
      const next = await fetchPage((lastMeta?.currentPage ?? pages.length) + 1);
      setPages((prev) => [...prev, next].slice(0, MAX_DISCOVERY_PAGES)); // append, capped
    } catch (e) { setError(e); } finally { setIsFetchingNextPage(false); }
  }, [fetchPage, hasNextPage, isFetchingNextPage, lastMeta, pages.length]);

  const events = useMemo(() => {
    const seen = new Set(); const out = [];
    for (const page of pages) for (const row of page.rows) {
      const k = row?.id ?? JSON.stringify(row);
      if (!seen.has(k)) { seen.add(k); out.push(row); }
    }
    return out;
  }, [pages]);

  return {
    events, pages, meta: lastMeta, error, isError: Boolean(error),
    isLoading, loading: isLoading, isFetchingNextPage, loadingMore: isFetchingNextPage,
    hasNextPage, hasMore: hasNextPage, fetchNextPage, loadMore: fetchNextPage,
    refetch: loadFirst,
  };
}

export function useEventList(params = {}) {
  const { limit, per_page: perPage, ...rest } = params;
  return useAppendList('/events/public/list', { ...rest, per_page: perPage ?? limit ?? 12 }, ['discovery', 'list']);
}

export function useCategoryEvents(categoryId, params = {}) {
  const { limit, per_page: perPage, ...rest } = params;
  return useAppendList(
    `/events/public/category/${encodeURIComponent(String(categoryId ?? ''))}`,
    { ...rest, per_page: perPage ?? limit ?? 12 },
    ['discovery', 'category', String(categoryId ?? '')],
    Boolean(categoryId),
  );
}

/** Debounced (300ms) autocomplete; <2 chars => no request, no suggestions. */
export function useEventSearch(query, { debounceMs = 300 } = {}) {
  const trimmed = String(query ?? '').trim();
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    if (trimmed.length < 2) { setDebounced(''); return undefined; }
    const t = setTimeout(() => setDebounced(trimmed), debounceMs);
    return () => clearTimeout(t);
  }, [trimmed, debounceMs]);
  const active = trimmed.length >= 2 && debounced === trimmed;
  const result = useCachedQuery({
    queryKey: ['discovery', 'search', debounced],
    queryFn: async () => {
      const res = await api.get('/events/public/search', { params: { q: debounced } });
      const data = res.data?.data ?? [];
      return Array.isArray(data) ? data : [];
    },
    enabled: active,
    staleTime: 60000,
  });
  return {
    suggestions: active ? (result.data ?? []) : [],
    loading: trimmed.length >= 2 && (!active || result.isFetching),
    error: active ? result.error : null,
    isError: active && result.isError,
  };
}

/** Static filter options; staleTime Infinity = fetched once per session. */
export function useEventFilters() {
  const query = useCachedQuery({
    queryKey: ['discovery', 'filters'],
    queryFn: async () => {
      const res = await api.get('/events/public/filters');
      return res.data?.data ?? res.data ?? {};
    },
    staleTime: Infinity,
  });
  return {
    ...query,
    filters: query.data ?? null,
    categories: query.data?.categories ?? [],
    priceRange: query.data?.price_range ?? null,
    dateRanges: query.data?.date_ranges ?? [],
    loading: query.isLoading,
  };
}

export function useEventDetail(eventId) {
  const query = useCachedQuery({
    queryKey: ['discovery', 'detail', String(eventId ?? '')],
    queryFn: async () => {
      const res = await api.get(`/events/${encodeURIComponent(String(eventId))}`);
      return res.data?.data ?? res.data ?? null;
    },
    enabled: Boolean(eventId),
  });
  return { ...query, event: query.data ?? null, loading: query.isLoading };
}

export function useEventPricing(eventId) {
  const query = useCachedQuery({
    queryKey: ['discovery', 'pricing', String(eventId ?? '')],
    queryFn: async () => {
      const res = await api.get(`/events/public/${encodeURIComponent(String(eventId))}/pricing`);
      return res.data?.data ?? res.data ?? null;
    },
    enabled: Boolean(eventId),
    refetchInterval: 30000,
  });
  return { ...query, pricing: query.data ?? null, loading: query.isLoading };
}

export function useRelatedEvents(eventId, limit = 4) {
  const query = useCachedQuery({
    queryKey: ['discovery', 'related', String(eventId ?? ''), limit],
    queryFn: async () => {
      const res = await api.get(`/events/${encodeURIComponent(String(eventId))}/related`, { params: { limit } });
      return extractRows(res.data);
    },
    enabled: Boolean(eventId),
    staleTime: 60000,
  });
  return { ...query, related: query.data ?? [], events: query.data ?? [], loading: query.isLoading };
}
