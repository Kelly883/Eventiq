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
