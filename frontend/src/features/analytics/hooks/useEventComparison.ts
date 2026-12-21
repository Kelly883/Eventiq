import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import { isValidAnalyticsRange, type AnalyticsRangeParams } from '../utils/analyticsParams';
import { analyticsQueryOptions } from './analyticsRetry';

export function useEventComparison(eventIds: number[], params: AnalyticsRangeParams) {
  return useQuery({
    queryKey: analyticsKeys.comparison({ eventIds, ...params }),
    queryFn: () => analyticsService.getComparison(eventIds, params),
    enabled: eventIds.length > 0 && isValidAnalyticsRange(params),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
  });
}

/** The organizer's own events, offered as comparison choices. */
export function useOrganizerEventOptions() {
  return useQuery({
    queryKey: [...analyticsKeys.all, 'organizer-events'] as const,
    queryFn: () => analyticsService.getOrganizerEvents(),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
  });
}

/** PRD step 225 name. */
export const useAnalyticsComparison = useEventComparison;
