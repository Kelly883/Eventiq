import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import type { SalesVelocityInterval } from '../types';
import { isValidAnalyticsRange, type AnalyticsRangeParams } from '../utils/analyticsParams';
import { analyticsQueryOptions } from './analyticsRetry';

export function useSalesVelocity(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
  interval: SalesVelocityInterval = 'daily',
) {
  return useQuery({
    queryKey: analyticsKeys.velocity({ eventId, ...params, interval }),
    queryFn: () => analyticsService.getSalesVelocity(eventId as string, params, interval),
    enabled: Boolean(eventId) && isValidAnalyticsRange(params),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
    // Step 225: same 30s live refresh as the summary dashboard.
    refetchInterval: 30000,
  });
}

/** PRD step 225 name (granularity = interval). */
export const useSalesVelocityChart = useSalesVelocity;
