import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import { isValidAnalyticsRange, type AnalyticsRangeParams } from '../utils/analyticsParams';
import { analyticsQueryOptions } from './analyticsRetry';
import { track } from '../../../lib/analytics';

export function useAnalyticsSummary(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
  tierId?: number | string | null,
) {
  return useQuery({
    queryKey: analyticsKeys.summary({ eventId, ...params, tierId: tierId ?? null }),
    queryFn: async () => {
      const data = await analyticsService.getSummary(eventId as string, params, { tierId });
      // Mixpanel: env-gated no-op without VITE_MIXPANEL_TOKEN (owner item).
      track('Analytics Data Fetched', { section: 'summary' });
      return data;
    },
    enabled: Boolean(eventId) && isValidAnalyticsRange(params),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
    // Step 197 live dashboard: silent background refresh.
    refetchInterval: 30000,
  });
}

/** PRD step 225 name. */
export const useSalesAnalyticsDashboard = useAnalyticsSummary;
