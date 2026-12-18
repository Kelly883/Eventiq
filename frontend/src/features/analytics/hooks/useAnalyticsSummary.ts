import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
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
    staleTime: 60_000,
  });
}
