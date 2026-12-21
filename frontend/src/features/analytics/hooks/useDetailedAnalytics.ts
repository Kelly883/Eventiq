import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import { isValidAnalyticsRange, type AnalyticsRangeParams } from '../utils/analyticsParams';
import { analyticsQueryOptions } from './analyticsRetry';
import { track } from '../../../lib/analytics';

export function useDetailedAnalytics(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
  extra: { tierId?: number | string | null; transactionsPage?: number; transactionsPerPage?: number } = {},
) {
  return useQuery({
    queryKey: [...analyticsKeys.all, 'detailed', { eventId, ...params, ...extra }] as const,
    queryFn: async () => {
      const data = await analyticsService.getDetailed(eventId as string, params, extra);
      track('Analytics Data Fetched', { section: 'detailed' });
      return data;
    },
    enabled: Boolean(eventId) && isValidAnalyticsRange(params),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
  });
}
