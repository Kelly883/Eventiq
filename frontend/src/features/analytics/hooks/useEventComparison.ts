import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { analyticsService } from '../services/analyticsService';
import type { AnalyticsRangeParams } from '../utils/analyticsParams';

export function useEventComparison(eventIds: number[], params: AnalyticsRangeParams) {
  return useQuery({
    queryKey: analyticsKeys.comparison({ eventIds, ...params }),
    queryFn: () => analyticsService.getComparison(eventIds, params),
    enabled: eventIds.length > 0,
    retry: false,
    staleTime: 60_000,
  });
}

/** The organizer's own events, offered as comparison choices. */
export function useOrganizerEventOptions() {
  return useQuery({
    queryKey: [...analyticsKeys.all, 'organizer-events'] as const,
    queryFn: () => analyticsService.getOrganizerEvents(),
    retry: false,
    staleTime: 60_000,
  });
}
