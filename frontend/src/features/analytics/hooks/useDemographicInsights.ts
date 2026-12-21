import { useQuery } from '@tanstack/react-query';
import { analyticsKeys } from '../../../lib/queryKeys';
import { ANALYTICS_STALE_TIME_MS } from '../constants/analytics';
import { analyticsService } from '../services/analyticsService';
import { isValidAnalyticsRange, type AnalyticsRangeParams } from '../utils/analyticsParams';
import { analyticsQueryOptions } from './analyticsRetry';
import { track } from '../../../lib/analytics';

/**
 * PRD step 225 demographic insights, lazy-loaded only when expanded.
 *
 * ACCEPTED-DEVIATION (geographic/demographic breakdown): checkout
 * collects no attendee age/gender/location (orders carry only billing
 * name/email/phone), so no geographic or demographic distribution
 * exists to report and none is fabricated. What IS real is the
 * attendee breakdown by ticket tier, returned here from the summary
 * endpoint's tier rows.
 */
export function useDemographicInsights(
  eventId: string | undefined,
  params: AnalyticsRangeParams,
  expanded: boolean,
) {
  const query = useQuery({
    queryKey: [...analyticsKeys.all, 'demographics', { eventId, ...params }] as const,
    queryFn: async () => {
      const data = await analyticsService.getSummary(eventId as string, params);
      track('Analytics Data Fetched', { section: 'demographics' });
      return data;
    },
    enabled: Boolean(eventId) && expanded && isValidAnalyticsRange(params),
    ...analyticsQueryOptions,
    staleTime: ANALYTICS_STALE_TIME_MS,
  });
  return {
    ...query,
    byTier: query.data?.tiers ?? [],
    geographic: null,
    geographicUnavailableReason:
      'Attendee location/demographics are not collected at checkout, so no geographic breakdown is available.',
  };
}
