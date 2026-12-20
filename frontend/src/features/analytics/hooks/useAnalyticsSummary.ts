import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import type { AnalyticsRangeParams } from '../utils/analyticsParams';

export function useAnalyticsSummary(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
) {
  return useQuery({
    queryKey: analyticsKeys.summary({ eventId, ...params }),
    queryFn: () => analyticsService.getSummary(eventId as string, params),
    enabled: Boolean(eventId),
    retry: false,
    staleTime: ANALYTICS_STALE_TIME_MS,
    // Step 197 live dashboard: silent background refresh.
    refetchInterval: 30000,
  });
}
