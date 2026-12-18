import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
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
    staleTime: 60_000,
  });
}
