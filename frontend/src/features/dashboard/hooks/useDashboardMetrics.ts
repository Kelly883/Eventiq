import { useQuery } from '@tanstack/react-query';
import { useRef, useEffect } from 'react';
import {
  fetchDashboardActivityFeed,
  fetchDashboardMetrics,
  type DashboardActivityParams,
} from '../services/dashboardService';

// Debounce function to limit the rate of callbacks
const debounce = (func: Function, wait: number) => {
  let timeout: ReturnType<typeof setTimeout>;
  return (...args: any[]) => {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
};

/**
 * The optional activity SSE stream carries buyer emails/sales data.
 * EventSource cannot send an Authorization header, so the only safe
 * configuration is a SAME-ORIGIN endpoint that cookie-authenticates
 * and scopes activities to the signed-in organizer server-side. A
 * cross-origin (or protocol-relative) VITE_ACTIVITY_STREAM_URL is
 * refused outright — polling remains the transport — rather than
 * opening an unauthenticated, unscoped stream.
 */
export function allowedActivityStreamUrl(
  streamUrl: string | undefined | null,
  origin: string | undefined =
    typeof window !== 'undefined' ? window.location.origin : undefined,
): string | null {
  if (!streamUrl || !origin) return null;
  try {
    const url = new URL(streamUrl, origin);
    if (url.origin !== origin) return null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export type TrendDirection = 'up' | 'down' | 'neutral';

export interface Trend {
  direction: TrendDirection;
  percentage: string;
}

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

export interface DashboardMetrics {
  /** Per-currency net revenue. The legacy scalar totalRevenue sums across
   * currencies and must not be displayed as a single-currency total. */
  revenueByCurrency: RevenueByCurrency[];
  totalEvents: number;
  eventsPublished: number;
  activeEvents: number;
  pendingReviewEvents: number;
  draftEvents: number;
  totalTicketsSold: number;
  ticketsRefunded: number;
  /** null when page views are not tracked (backend reports null). */
  totalPageViews: number | null;
  pageViewsAvailable: boolean;
  /** null when the backend has no comparison period (all_time) or does
   * not track the trend; the UI hides the badge instead of showing 0%. */
  revenueTrend: Trend | null;
  eventsTrend: Trend | null;
  ticketsTrend: Trend | null;
  pageViewsTrend: Trend | null;
}

/** UI date ranges -> the values the backend `overview` endpoint understands. */
export const METRIC_DATE_RANGES = [
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'all_time',
] as const;

export type MetricDateRange = (typeof METRIC_DATE_RANGES)[number];

/**
 * The backend reports a trend as `{ direction: 'up' | 'down' | 'flat',
 * percentageChange: number }`, or `null` when there is no comparison
 * period (all_time) / the metric is untracked. The card expects `neutral`
 * and a pre-formatted percentage string, so translate once here instead
 * of in every consumer. A null/missing trend stays null — never a
 * fabricated neutral 0%.
 */
export const normalizeTrend = (
  raw?: { direction?: string; percentageChange?: number } | null,
): Trend | null => {
  if (raw == null) return null;
  const direction: TrendDirection =
    raw?.direction === 'up' ? 'up' : raw?.direction === 'down' ? 'down' : 'neutral';

  const pct = typeof raw?.percentageChange === 'number' && Number.isFinite(raw.percentageChange)
    ? raw.percentageChange
    : 0;

  const rounded = Math.round(pct * 10) / 10;
  const magnitude = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  const sign = rounded > 0 ? '+' : '';

  return { direction, percentage: `${sign}${magnitude}%` };
};

interface RawMetricsPayload {
  metrics?: {
    totalEvents?: number;
    eventsPublished?: number;
    activeEvents?: number;
    upcomingEventCount?: number;
    pendingReviewEvents?: number;
    draftEvents?: number;
    totalTicketsSold?: number;
    ticketsRefunded?: number;
    totalRevenue?: number;
    revenueByCurrency?: Array<Partial<RevenueByCurrency> & { currency?: string }>;
    totalPageViews?: number | null;
    pageViewsAvailable?: boolean;
  };
  trends?: {
    ticketsSold?: { direction?: string; percentageChange?: number } | null;
    revenue?: { direction?: string; percentageChange?: number } | null;
    pageViews?: { direction?: string; percentageChange?: number } | null;
  };
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export const normalizeRevenueByCurrency = (
  raw: Array<Partial<RevenueByCurrency> & { currency?: string }> | undefined,
): RevenueByCurrency[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row) => row && row.currency)
    .map((row) => ({
      currency: String(row.currency).toUpperCase(),
      gross: num(row.gross),
      refunds: num(row.refunds),
      net: num(row.net),
      orders: num(row.orders),
      tickets_sold: num(row.tickets_sold),
      tickets_refunded: num(row.tickets_refunded),
      net_tickets: num(row.net_tickets),
    }));
};

/** Maps the API payload onto the shape the metric cards render. */
export const normalizeMetrics = (payload: RawMetricsPayload | undefined): DashboardMetrics => {
  const metrics = payload?.metrics ?? {};
  const trends = payload?.trends ?? {};

  const revenueByCurrency = normalizeRevenueByCurrency(metrics.revenueByCurrency);
  // Older payloads without the per-currency breakdown: only trust the
  // scalar when it is zero (no sales); a nonzero mixed-currency scalar
  // cannot be labelled honestly, so leave the breakdown empty.
  const pageViewsAvailable =
    metrics.pageViewsAvailable ?? metrics.totalPageViews != null;

  return {
    revenueByCurrency,
    totalEvents: num(metrics.totalEvents),
    eventsPublished: num(metrics.eventsPublished ?? metrics.totalEvents),
    // Active excludes pending-review/draft/completed; older payloads
    // only had upcomingEventCount with the same definition.
    activeEvents: num(metrics.activeEvents ?? metrics.upcomingEventCount ?? metrics.eventsPublished),
    pendingReviewEvents: num(metrics.pendingReviewEvents),
    draftEvents: num(metrics.draftEvents),
    totalTicketsSold: num(metrics.totalTicketsSold),
    ticketsRefunded: num(metrics.ticketsRefunded),
    totalPageViews:
      pageViewsAvailable && metrics.totalPageViews != null
        ? num(metrics.totalPageViews)
        : null,
    pageViewsAvailable: Boolean(pageViewsAvailable && metrics.totalPageViews != null),
    revenueTrend: normalizeTrend(trends.revenue),
    // The backend does not track an event-count trend.
    eventsTrend: null,
    ticketsTrend: normalizeTrend(trends.ticketsSold),
    pageViewsTrend: normalizeTrend(trends.pageViews),
  };
};

export function useDashboardMetrics(
  dateRange: MetricDateRange = 'last_30_days',
  category?: string,
  autoRefreshEnabled = false,
) {
  return useQuery({
    queryKey: ['dashboard', 'metrics', dateRange, category ?? 'all'],
    queryFn: async (): Promise<DashboardMetrics> => {
      const data = await fetchDashboardMetrics({
        dateRange,
        category: category && category !== 'all' ? category : undefined,
      });
      return normalizeMetrics(data);
    },
    staleTime: 30_000, // PRD step 226: overview cache 30s
    // Step 255: overview metrics refetch every 30s when auto-refresh on.
    refetchInterval: autoRefreshEnabled ? 30_000 : false,
    refetchIntervalInBackground: false,
    retry: 1,
  });
}

export interface SalesActivityItem {
  id: string;
  timestamp: string;
  eventId: string;
  eventName: string;
  eventInitials: string;
  tier: string;
  tierId?: string;
  quantity: number;
  price: number;
  totalAmount?: number;
  currency?: string;
  buyerEmail?: string;
}

export interface SalesActivityResponse {
  activities: SalesActivityItem[];
  lastRefresh: string;
}

/** The feed must feel live even when SSE is unavailable, so poll as a floor. */
export const ACTIVITY_POLL_INTERVAL_MS = 30_000;

/** Default staleTime: 30s off-peak, consumers can override for 15s peak. */
export const ACTIVITY_STALE_TIME_MS = 1000 * 30;

/** Filters as the UI holds them; translated to API params below. */
export interface ActivityFilterInput {
  event?: string;
  tier?: string;
  dateFrom?: string;
  dateTo?: string;
}

/**
 * The UI filters by tier id and event id, while the API expects the same
 * values under different names. A date-only `dateTo` is widened to the end
 * of that day so sales later in the evening are not dropped.
 */
export const toActivityQueryParams = (
  filters: ActivityFilterInput,
): DashboardActivityParams => {
  const params: DashboardActivityParams = { limit: 50 };

  if (filters.event) params.eventId = filters.event;
  if (filters.tier) params.tierId = filters.tier;

  if (filters.dateFrom) {
    const from = new Date(filters.dateFrom);
    if (!Number.isNaN(from.getTime())) params.startDate = from.toISOString();
  }

  if (filters.dateTo) {
    const to = new Date(filters.dateTo);
    if (!Number.isNaN(to.getTime())) {
      to.setHours(23, 59, 59, 999);
      params.endDate = to.toISOString();
    }
  }

  return params;
};

/** Map raw API event stream message onto our internal item shape. */
export const normalizeActivity = (raw: any): SalesActivityItem => ({
  id: String(raw?.id ?? ''),
  timestamp: raw?.timestamp ?? '',
  eventId: String(raw?.eventId ?? raw?.event_id ?? ''),
  eventName: raw?.eventName ?? raw?.event_name ?? '',
  eventInitials: raw?.eventInitials ?? raw?.event_initials ?? 'EV',
  tier: raw?.tier ?? raw?.tierName ?? '',
  tierId: raw?.tierId ?? raw?.tier_id ?? undefined,
  quantity: Number(raw?.quantity ?? 0),
  price: Number(raw?.price ?? raw?.unitPrice ?? raw?.unit_price ?? 0),
  totalAmount:
    raw?.totalAmount != null ? Number(raw.totalAmount) : undefined,
  currency: raw?.currency ? String(raw.currency).toUpperCase() : undefined,
  buyerEmail: raw?.buyerEmail ?? raw?.buyer_email ?? undefined,
});

export function useSalesActivity(filters: ActivityFilterInput, autoRefreshEnabled = true) {
  const streamUrl = allowedActivityStreamUrl(
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ACTIVITY_STREAM_URL
      : undefined,
  );

  return useQuery({
    queryKey: ['sales', 'activity', filters],
    queryFn: async (): Promise<SalesActivityItem[]> => {
      const data = await fetchDashboardActivityFeed(
        toActivityQueryParams(filters),
      );
      const rows = data?.activities ?? data ?? [];
      return Array.isArray(rows) ? rows.map(normalizeActivity) : [];
    },
    staleTime: ACTIVITY_STALE_TIME_MS,
    refetchInterval: streamUrl || !autoRefreshEnabled ? false : ACTIVITY_POLL_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

const SSE_MAX_CONSECUTIVE_FAILURES = 5;
const SSE_MAX_BACKOFF_MS = 30_000;

/**
 * Optional real-time upgrade over the 30s poll.
 *
 * The backend does not ship an SSE endpoint yet, so the stream is opt-in via
 * `VITE_ACTIVITY_STREAM_URL` and must be same-origin (see
 * allowedActivityStreamUrl): a cross-origin URL is ignored, never
 * connected to unauthenticated. Without an allowed stream we never open
 * a connection (and never log a stream error); polling keeps the feed
 * current. When a stream IS configured we still fall back to polling if
 * it keeps failing.
 */
export interface SalesActivitySseError {
  message: string;
  consecutiveFailures: number;
  totalFailures: number;
}

export function useSalesActivitySSE(
  onMessage: (activities: SalesActivityItem[]) => void,
  onSseError?: (error: SalesActivitySseError) => void,
) {
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onMessageRef = useRef(onMessage);
  const onSseErrorRef = useRef(onSseError);
  const isOnlineRef = useRef(true);

  // Keep callback ref current without triggering effect re-run
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    onSseErrorRef.current = onSseError;
  }, [onSseError]);

  // Handle online/offline events to trigger reconnection on network recovery
  useEffect(() => {
    const handleOnline = () => {
      isOnlineRef.current = true;
      // Trigger immediate reconnect if we have a stream URL and no active connection
      const streamUrl = allowedActivityStreamUrl(
        (import.meta as unknown as { env?: Record<string, string> }).env
          ?.VITE_ACTIVITY_STREAM_URL,
      );
      if (streamUrl && !eventSourceRef.current) {
        // The main effect will handle reconnection since disposed will be false
        // Force a re-run by using a state change or just let the existing logic handle it
        // We'll use a custom event to signal the main effect
        window.dispatchEvent(new CustomEvent('network-recovered'));
      }
    };

    const handleOffline = () => {
      isOnlineRef.current = false;
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);


    // Also listen for visibility change to prevent unnecessary connections when tab is hidden
    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Tab is hidden - close the connection to save resources
        if (eventSourceRef.current) {
          eventSourceRef.current.close();
          eventSourceRef.current = null;
        }
      } else {
        // Tab is visible again - ask the main effect to reconnect if the
        // connection was closed while hidden (it owns connect()).
        const streamUrl = allowedActivityStreamUrl(
          (import.meta as unknown as { env?: Record<string, string> }).env
            ?.VITE_ACTIVITY_STREAM_URL,
        );
        if (streamUrl && !eventSourceRef.current) {
          window.dispatchEvent(new CustomEvent('network-recovered'));
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    const streamUrl = allowedActivityStreamUrl(
      (import.meta as unknown as { env?: Record<string, string> }).env
        ?.VITE_ACTIVITY_STREAM_URL,
    );
    if (!streamUrl) return;

    let disposed = false;
    let consecutiveFailures = 0;

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(SSE_MAX_BACKOFF_MS, 1000 * 2 ** consecutiveFailures);
      reconnectTimeoutRef.current = setTimeout(connect, delay);
    };

    const connect = () => {
      if (disposed) return;
      // Don't attempt connection if offline
      if (!isOnlineRef.current) {
        scheduleReconnect();
        return;
      }
      // withCredentials: same-origin cookie auth is what lets the
      // server scope the stream to the signed-in organizer.
      const eventSource = new EventSource(streamUrl, { withCredentials: true });
      eventSourceRef.current = eventSource;

      eventSource.onopen = () => {
        consecutiveFailures = 0;
      };

      eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.activities) {
          debounce(onMessageRef.current, 100)((data.activities as any[]).map(normalizeActivity));
        }
      } catch {
        console.error('[activity-stream] ignoring malformed SSE payload');
      }
    };

      eventSource.onerror = () => {
        eventSource.close();
        if (disposed) return;

        consecutiveFailures += 1;
        onSseErrorRef.current?.({
          message: '[activity-stream] stream unavailable',
          consecutiveFailures,
          totalFailures: consecutiveFailures,
        });
        if (consecutiveFailures > SSE_MAX_CONSECUTIVE_FAILURES) {
          console.warn('[activity-stream] stream unavailable; relying on 30s polling');
          return;
        }
        scheduleReconnect();
      };
    };

    // Also listen for network recovery to trigger immediate reconnect
    const handleNetworkRecovered = () => {
      if (disposed) return;
      consecutiveFailures = 0;
      connect();
    };

    window.addEventListener('network-recovered', handleNetworkRecovered);

    connect();

    return () => {
      disposed = true;
      eventSourceRef.current?.close();
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      window.removeEventListener('network-recovered', handleNetworkRecovered);
    };
  }, []);

  return eventSourceRef;
}
