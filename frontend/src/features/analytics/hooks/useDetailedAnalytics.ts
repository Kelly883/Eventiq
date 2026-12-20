import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import type { AnalyticsRangeParams } from '../utils/analyticsParams';

export function useDetailedAnalytics(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
) {
  return useQuery({
    queryKey: [...analyticsKeys.all, 'detailed', { eventId, ...params }] as const,
    queryFn: () => analyticsService.getDetailed(eventId as string, params),
    enabled: Boolean(eventId),
    retry: false,
    staleTime: ANALYTICS_STALE_TIME_MS,
  });
}
