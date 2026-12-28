import {
  useQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  createOrganizerEvent,
  deleteOrganizerEvent,
  fetchDashboardEventDetail,
  fetchDashboardEvents,
  updateOrganizerEvent,
} from '../services/dashboardService';

export interface EventTier {
  tier: string;
  sold: number;
  capacity: number;
  price: number;
}

export interface EventPricingPoint {
  label: string;
  price: number;
  date: string;
  endDate?: string;
  isActive?: boolean;
  countdownSeconds?: number | null;
}

/** One currency's orders-based totals; never sum across currencies. */
export interface RevenueByCurrency {
  currency: string;
  gross: number;
  refunds: number;
  net: number;
  orders: number;
  tickets_sold: number;
  tickets_refunded: number;
  net_tickets: number;
}

export const normalizeRevenueByCurrency = (raw: unknown): RevenueByCurrency[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row) => row && typeof row === 'object' && (row as { currency?: unknown }).currency)
    .map((row: any) => ({
      currency: String(row.currency).toUpperCase(),
      gross: toNumber(row.gross),
      refunds: toNumber(row.refunds),
      net: toNumber(row.net),
      orders: toNumber(row.orders),
      tickets_sold: toNumber(row.tickets_sold),
      tickets_refunded: toNumber(row.tickets_refunded),
      net_tickets: toNumber(row.net_tickets),
    }));
};

export interface EventData {
  id: string | number;
  title: string;
  desc?: string;
  bannerUrl?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  start_date?: string;
  end_date?: string;
  venueName?: string;
  venue_name?: string;
  revenue?: number;
  revenueByCurrency?: RevenueByCurrency[];
  attendeeCount?: number;
  ticketsSold?: number;
  ticketsTotal?: number;
  progressPercent?: number;
  organizerName?: string;
  category?: string;
  tiers?: EventTier[];
  pricing_timeline?: EventPricingPoint[];
}

export interface EventsResponse {
  data: EventData[];
  meta?: {
    current_page: number;
    last_page: number;
    per_page: number;
    total: number;
  };
}

export interface EventDetailResponse {
  data: EventData;
}

const EVENTS_QUERY_KEY = ['organizer', 'events'];
const EVENT_DETAIL_QUERY_KEY = (eventId: string | number) => ['organizer', 'events', eventId];

/** Backend status -> the badge vocabulary the dashboard card understands. */
const STATUS_MAP: Record<string, string> = {
  published: 'published',
  live: 'published',
  active: 'published',
  past: 'completed',
  archived: 'completed',
  completed: 'completed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  draft: 'draft',
  flagged: 'flagged',
  pending_review: 'pending_review',
  pending: 'pending_review',
};

/**
 * Mirrors the backend `status=completed` definition: archived, or
 * published/flagged whose end (or start, if no end) has passed — so rows
 * returned by the Completed filter badge as Completed, not Published.
 */
export const normalizeEventStatus = (
  status?: string | null,
  endDate?: string | null,
  startDate?: string | null,
  now: Date = new Date(),
): string => {
  const key = String(status ?? '').toLowerCase();
  if (key === 'published' || key === 'flagged' || key === 'live') {
    const boundary = endDate ?? startDate;
    const parsed = boundary ? new Date(boundary) : null;
    if (parsed && !Number.isNaN(parsed.getTime()) && parsed < now) {
      return 'completed';
    }
  }
  // Unknown/missing must never masquerade as published/active.
  return STATUS_MAP[key] ?? 'unknown';
};

/** Category arrives as a plain string (or null); trim blanks away. */
export const normalizeCategory = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
};

const toNumber = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

/** Maps one API event row onto the shape the dashboard card renders. */
export const normalizeEvent = (raw: any): EventData => {
  const ticketsSold = toNumber(raw?.ticketsSold ?? raw?.tickets_sold);
  const capacity = toNumber(raw?.capacity ?? raw?.ticketsTotal);
  const progress =
    raw?.progressPercent != null
      ? toNumber(raw.progressPercent)
      : capacity > 0
        ? Math.round((ticketsSold / capacity) * 100)
        : 0;

  const startDate = raw?.startDatetime ?? raw?.start_date ?? raw?.start_datetime ?? undefined;
  const endDate = raw?.endDatetime ?? raw?.end_date ?? raw?.end_datetime ?? undefined;

  return {
    id: raw?.id,
    title: raw?.title ?? 'Untitled Event',
    desc: raw?.description ?? raw?.desc ?? undefined,
    bannerUrl: raw?.bannerUrl ?? raw?.banner_image_url ?? undefined,
    status: normalizeEventStatus(raw?.raw_status ?? raw?.status, endDate, startDate),
    startDate,
    endDate,
    venueName: raw?.venueName ?? raw?.venue_name ?? undefined,
    revenue: toNumber(raw?.revenue),
    revenueByCurrency: normalizeRevenueByCurrency(raw?.revenueByCurrency),
    attendeeCount: toNumber(raw?.attendeeCount ?? raw?.attendee_count ?? ticketsSold),
    ticketsSold,
    ticketsTotal: capacity,
    progressPercent: Math.min(100, Math.max(0, progress)),
    organizerName: raw?.organizerName ?? raw?.organizer?.displayName ?? undefined,
    category: normalizeCategory(raw?.category),
  };
};

export interface EventListFilters {
  status?: string;
  category?: string;
  dateRange?: string;
  search?: string;
}

export interface EventsPagination {
  currentPage: number;
  lastPage: number;
  perPage: number;
  total: number;
}

interface EventsPage {
  events: EventData[];
  pagination: EventsPagination;
}

export const EVENTS_PAGE_SIZE = 20;

/** Backend caps `search` at 255 chars; trim and clamp before sending. */
export const normalizeEventSearch = (search?: string | null): string | undefined => {
  const trimmed = (search ?? '').trim().slice(0, 255).trim();
  return trimmed ? trimmed : undefined;
};

export interface NormalizedEventListFilters {
  status?: string;
  category?: string;
  search?: string;
}

/**
 * Canonical filter shape used for both the query key and the request
 * params, so equivalent inputs (blank vs absent search, 'all' vs absent
 * status) share one cache entry and any real change — including a new
 * search term — starts a fresh infinite query at page 1.
 */
export const normalizeEventListFilters = (
  filters: EventListFilters = {},
): NormalizedEventListFilters => ({
  status: filters.status && filters.status !== 'all' ? filters.status : undefined,
  category:
    filters.category && filters.category !== 'all' ? filters.category : undefined,
  search: normalizeEventSearch(filters.search),
});

/** Query params for one page of GET /organizer/dashboard/events. */
export const toEventListParams = (filters: EventListFilters, page: number) => ({
  ...normalizeEventListFilters(filters),
  page,
  perPage: EVENTS_PAGE_SIZE,
});

/**
 * Paginated organizer events for the dashboard. The endpoint returns
 * `{ events, pagination: { currentPage, lastPage, perPage, total } }`
 * (perPage capped at 50 server-side); pages accumulate via load-more
 * instead of silently truncating at the first page. Search is
 * server-side (case-insensitive title substring), so it covers every
 * page, not just the ones already loaded.
 */
export function useEvents(filters: EventListFilters = {}) {
  const normalized = normalizeEventListFilters(filters);
  const query = useInfiniteQuery<
    EventsPage,
    Error,
    InfiniteData<EventsPage, number>,
    readonly unknown[],
    number
  >({
    queryKey: [...EVENTS_QUERY_KEY, normalized],
    initialPageParam: 1,
    // Keep the previous list on screen while a new search/filter loads
    // instead of flashing skeletons on every keystroke pause.
    placeholderData: (previousData) => previousData,
    queryFn: async ({ pageParam }): Promise<EventsPage> => {
      const data = await fetchDashboardEvents(
        toEventListParams(normalized, pageParam),
      );
      const rows = data?.events ?? data?.data ?? data ?? [];
      const rawPagination = data?.pagination ?? data?.meta ?? {};
      const events = Array.isArray(rows) ? rows.map(normalizeEvent) : [];
      return {
        events,
        pagination: {
          currentPage: toNumber(rawPagination.currentPage ?? rawPagination.current_page ?? pageParam),
          lastPage: toNumber(rawPagination.lastPage ?? rawPagination.last_page ?? pageParam),
          perPage: toNumber(rawPagination.perPage ?? rawPagination.per_page ?? EVENTS_PAGE_SIZE),
          total: toNumber(rawPagination.total ?? events.length),
        },
      };
    },
    getNextPageParam: (lastPage) =>
      lastPage.pagination.currentPage < lastPage.pagination.lastPage
        ? lastPage.pagination.currentPage + 1
        : undefined,
    staleTime: 1000 * 60 * 2,
  });

  const pages = query.data?.pages ?? [];
  // Dedupe across pages: an event created between page fetches can shift
  // rows across the boundary and repeat an id.
  const seen = new Set<string>();
  const events = pages.flatMap((page) => page.events).filter((ev) => {
    const key = String(ev.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    events,
    pagination: pages.length ? pages[pages.length - 1].pagination : null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isPlaceholderData: query.isPlaceholderData,
    error: query.error,
    refetch: query.refetch,
    fetchNextPage: query.fetchNextPage,
    hasNextPage: Boolean(query.hasNextPage),
    isFetchingNextPage: query.isFetchingNextPage,
  };
}

/** Maps the API event-detail payload onto the shape the widget renders. */
export const normalizeEventDetail = (raw: any): EventData => {
  const event = raw?.event ?? raw?.data ?? raw;
  const metrics = event?.metrics ?? {};

  const tiers: EventTier[] = (event?.tiers ?? []).map((tier: any) => ({
    tier: tier?.name ?? tier?.tier ?? 'General',
    sold: toNumber(tier?.soldCount ?? tier?.sold),
    capacity: toNumber(tier?.quantity ?? tier?.capacity),
    price: toNumber(tier?.price),
  }));

  const pricingTimeline: EventPricingPoint[] = (event?.pricingTimeline ?? event?.pricing_timeline ?? []).map(
    (point: any) => ({
      label: point?.label ?? point?.windowName ?? 'Price change',
      price: toNumber(point?.price),
      date: point?.date ?? point?.startDateTime ?? point?.startDate ?? '',
      endDate: point?.endDateTime ?? point?.endDate ?? '',
      isActive: point?.isActive === true,
      countdownSeconds: point?.countdownSeconds ?? null,
    }),
  );

  const ticketsSold = toNumber(metrics.totalTicketsSold ?? event?.ticketsSold);

  return {
    id: event?.id,
    title: event?.title ?? 'Untitled Event',
    desc: event?.description ?? event?.desc ?? undefined,
    bannerUrl: event?.bannerUrl ?? event?.banner_image_url ?? undefined,
    status: normalizeEventStatus(
      event?.raw_status ?? event?.status,
      event?.endDatetime ?? event?.endDate ?? event?.end_date,
      event?.startDatetime ?? event?.startDate ?? event?.start_date,
    ),
    startDate: event?.startDatetime ?? event?.startDate ?? event?.start_date ?? undefined,
    endDate: event?.endDatetime ?? event?.endDate ?? event?.end_date ?? undefined,
    venueName: event?.venueName ?? event?.venue_name ?? undefined,
    revenue: toNumber(metrics.totalRevenue ?? event?.revenue),
    revenueByCurrency: normalizeRevenueByCurrency(metrics.revenueByCurrency ?? event?.revenueByCurrency),
    category: normalizeCategory(event?.category),
    attendeeCount: toNumber(event?.attendeeCount ?? ticketsSold),
    ticketsSold,
    ticketsTotal: toNumber(event?.capacity),
    progressPercent:
      event?.capacity > 0 ? Math.round((ticketsSold / Number(event.capacity)) * 100) : 0,
    organizerName: event?.organizerName ?? event?.organizer?.displayName ?? undefined,
    tiers,
    pricing_timeline: pricingTimeline,
  };
};

export function useEventDetail(eventId: string | number | null, enabled = true) {
  return useQuery({
    queryKey: EVENT_DETAIL_QUERY_KEY(eventId!),
    queryFn: async (): Promise<EventData> => {
      const data = await fetchDashboardEventDetail(eventId!);
      return normalizeEventDetail(data);
    },
    enabled: !!eventId && enabled,
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 10,
    retry: 1,
  });
}

export function useCreateEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: Partial<EventData>) => {
      return createOrganizerEvent(data as Record<string, unknown>);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });
}

export function useUpdateEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string | number; data: Partial<EventData> }) => {
      return updateOrganizerEvent(id, data as Record<string, unknown>);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: EVENT_DETAIL_QUERY_KEY(variables.id) });
    },
  });
}

export function useDeleteEvent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string | number) => {
      return deleteOrganizerEvent(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });
}

export function usePrefetchEvent(eventId: string | number) {
  const queryClient = useQueryClient();

  return () => {
    queryClient.prefetchQuery({
      queryKey: EVENT_DETAIL_QUERY_KEY(eventId),
      queryFn: async () => {
        const data = await fetchDashboardEventDetail(eventId);
        return normalizeEventDetail(data);
      },
      staleTime: 1000 * 60 * 5,
    });
  };
}
