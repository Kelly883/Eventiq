export interface DiscoverySuggestion {
  id: number;
  title: string;
  organizer_name?: string;
  organizer?: { id?: number; name?: string | null } | null;
  start_datetime?: string;
  [key: string]: unknown;
}

export declare const MAX_DISCOVERY_PAGES: number;
export function useEventList(params?: Record<string, unknown>): {
  events: unknown[];
  pages: unknown[];
  total: number;
  hasMore: boolean;
  hasNextPage: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: unknown;
  loadMore: () => Promise<void>;
  fetchNextPage: () => Promise<void>;
  refetch: () => Promise<void>;
};
export function useCategoryEvents(
  categoryId: string,
  params?: Record<string, unknown>,
): ReturnType<typeof useEventList>;
export function useEventSearch(query: string): {
  suggestions: DiscoverySuggestion[];
  loading: boolean;
  failed: boolean;
  isError: boolean;
  error: unknown;
};
export function useEventFilters(): {
  filters: unknown;
  categories: unknown[];
  loading: boolean;
  error: unknown;
};
export function useEventDetail(eventId: number | string): {
  event: Record<string, unknown> | null;
  loading: boolean;
  error: unknown;
  refetch: () => Promise<void>;
};
export function useEventPricing(eventId: number | string, options?: { enabled?: boolean }): {
  pricing: unknown;
  loading: boolean;
  error: unknown;
};
export function useRelatedEvents(
  eventId: number | string,
  limit?: number,
  options?: { enabled?: boolean },
): { events: unknown[]; loading: boolean; error: unknown };
