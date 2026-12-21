import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { eventService } from '../services/eventService.js';
import { extractRows, parsePaginationMeta } from '../utils/publicEvent.js';

/**
 * Organizer event list state (GET /organizer/events?status&page&search).
 *
 * TanStack Query is the app's authoritative server-state layer (step 221
 * asked for SWR; adding a second cache would duplicate it). Each
 * tab/search/page combination is its own cache entry, so switching tabs
 * back within the stale window does not refetch, and the previous page
 * stays visible (placeholderData) while the next loads. Search and
 * pagination are server-side — the organizer may have more events than
 * one page, so client-side filtering would silently miss matches.
 * Public discovery browsing uses useEvents/useEvent from useEvents.ts.
 */
export const organizerEventListKey = (params = {}) => [
  'organizer-events',
  'list',
  params,
];

export const useEventList = (params = {}) => {
  const query = useQuery({
    queryKey: organizerEventListKey(params),
    queryFn: () => eventService.getList(params),
    staleTime: 30 * 1000,
    placeholderData: (previous) => previous,
  });
  const events = query.data ? extractRows(query.data) : [];
  return {
    events,
    meta: query.data ? parsePaginationMeta(query.data, events.length) : null,
    loading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error ?? null,
    refetch: query.refetch,
  };
};

/**
 * PRD step 221 — append-mode organizer list. Same cache keys per
 * tab/search; fetchNextPage appends the next page (deduped) instead of
 * replacing. Search stays server-side (accepted deviation from the
 * checklist's client-side line: client filtering would silently miss
 * matches beyond loaded pages). Optional QueryClient: when no provider
 * is present (isolated tests) falls back to direct service calls.
 */

export function useOrganizerEventListInfinite(params = {}) {
  const client = useContext(QueryClientContext);
  const { page: _page, ...baseParams } = params;
  const paramsJson = JSON.stringify(baseParams);
  const [pages, setPages] = useState([]);
  const [error, setError] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFetching, setIsFetching] = useState(false);
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);
  const [settledParamsJson, setSettledParamsJson] = useState(null);
  const seqRef = useRef(0);

  const fetchPage = useCallback(async (page) => {
    const queryFn = async () => {
      const data = await eventService.getList({ ...JSON.parse(paramsJson), page });
      const rows = extractRows(data);
      return { rows, meta: parsePaginationMeta(data, rows.length) };
    };
    return client
      ? client.fetchQuery({
          queryKey: organizerEventListKey({ ...JSON.parse(paramsJson), page }),
          queryFn, staleTime: 30000,
        })
      : queryFn();
  }, [client, paramsJson]);

  const refetch = useCallback(async () => {
    const seq = ++seqRef.current;
    setIsFetching(true);
    try {
      const first = await fetchPage(1);
      if (seq === seqRef.current) { setPages([first]); setError(null); }
      return first;
    } catch (e) {
      if (seq === seqRef.current) setError(e);
      return undefined;
    } finally {
      if (seq === seqRef.current) {
        setIsLoading(false); setIsFetching(false); setSettledParamsJson(paramsJson);
      }
    }
  }, [fetchPage, paramsJson]);

  useEffect(() => { setIsLoading(true); void refetch(); }, [refetch]);

  const meta = pages[pages.length - 1]?.meta ?? null;
  const hasNextPage = Boolean(meta && meta.currentPage < meta.lastPage);
  const fetchNextPage = useCallback(async () => {
    if (!hasNextPage || isFetchingNextPage) return;
    setIsFetchingNextPage(true);
    setIsFetching(true);
    try {
      const next = await fetchPage((meta?.currentPage ?? pages.length) + 1);
      setPages((prev) => [...prev, next]);
      setError(null);
    } catch (e) { setError(e); } finally {
      setIsFetchingNextPage(false); setIsFetching(false);
    }
  }, [fetchPage, hasNextPage, isFetchingNextPage, meta, pages.length]);

  const events = useMemo(() => {
    const seen = new Set(); const out = [];
    for (const page of pages) for (const row of page.rows) {
      const k = row?.id ?? JSON.stringify(row);
      if (!seen.has(k)) { seen.add(k); out.push(row); }
    }
    return out;
  }, [pages]);

  return {
    events, meta, loading: isLoading, isLoading,
    // Param change counts as fetching immediately (before the effect
    // flips state) so consumers never treat the new tab/search as
    // settled-good before its first load resolves (PRD 299 revert).
    isFetching: isFetching || settledParamsJson !== paramsJson,
    isFetchingNextPage, loadingMore: isFetchingNextPage,
    error, refetch, fetchNextPage, loadMore: fetchNextPage,
    hasNextPage, hasMore: hasNextPage,
  };
}

/** Single organizer event, cached so navigating away/back reuses it. */
export function useEventDetail(eventId, { enabled = true } = {}) {
  const client = useContext(QueryClientContext);
  const [state, setState] = useState({ event: null, loading: enabled && Boolean(eventId), error: null });
  const seqRef = useRef(0);
  const refetch = useCallback(async () => {
    if (!enabled || !eventId) { setState((s) => ({ ...s, loading: false })); return undefined; }
    const seq = ++seqRef.current;
    setState((s) => ({ ...s, loading: s.event === null }));
    try {
      const queryFn = async () => {
        const data = await eventService.getById(eventId);
        return data?.event || data?.data || data;
      };
      const event = client
        ? await client.fetchQuery({
            queryKey: ['organizer-events', 'detail', String(eventId)],
            queryFn, staleTime: 30000,
          })
        : await queryFn();
      if (seq === seqRef.current) setState({ event, loading: false, error: null });
      return event;
    } catch (error) {
      if (seq === seqRef.current) setState((s) => ({ ...s, loading: false, error }));
      return undefined;
    }
  }, [client, enabled, eventId]);
  useEffect(() => { void refetch(); }, [refetch]);
  return { ...state, isLoading: state.loading, refetch };
}

/**
 * Event form meta-state (step 221): dirty tracking against a saved
 * snapshot, validation errors, submission state. Form values stay in
 * the page; this hook tracks whether they differ from `snapshot`.
 */
export function useEventForm(snapshot) {
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const [errors, setErrors] = useState({});
  const [submissionState, setSubmissionState] = useState('idle'); // idle|saving|success|error
  const snapshotJson = useMemo(() => JSON.stringify(snapshot ?? null), [snapshot]);
  const savedJson = useMemo(() => JSON.stringify(savedSnapshot ?? null), [savedSnapshot]);
  const isDirty = snapshotJson !== savedJson;
  const markSaved = useCallback((next) => {
    setSavedSnapshot(next ?? snapshot);
    setSubmissionState('success');
    setErrors({});
  }, [snapshot]);
  const resetFormState = useCallback(() => {
    setSavedSnapshot(snapshot);
    setErrors({});
    setSubmissionState('idle');
  }, [snapshot]);
  return {
    isDirty, dirty: isDirty, errors, setErrors,
    submissionState, setSubmissionState,
    isSaving: submissionState === 'saving',
    markSaved, resetFormState,
  };
}
