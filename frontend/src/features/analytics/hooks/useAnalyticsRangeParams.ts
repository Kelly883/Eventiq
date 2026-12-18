import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  analyticsSearch,
  parseAnalyticsParams,
  type AnalyticsRangeParams,
  type ParsedAnalyticsParams,
} from '../utils/analyticsParams';

/**
 * Range state backed by the URL search params. Controls call setRange,
 * which rewrites startDate/endDate/interval/timezone in place (preserving
 * unrelated params such as event_ids); links use `search` to carry the
 * same range to the detailed / comparison / back destinations.
 */
export function useAnalyticsRangeParams(): ParsedAnalyticsParams & {
  search: string;
  setRange: (patch: Partial<AnalyticsRangeParams>) => void;
} {
  const [searchParams, setSearchParams] = useSearchParams();
  const parsed = useMemo(
    () => parseAnalyticsParams(searchParams),
    [searchParams],
  );

  const setRange = useCallback(
    (patch: Partial<AnalyticsRangeParams>) => {
      const merged: AnalyticsRangeParams = { ...parsed.params, ...patch };
      // Keep the range ordered when one bound moves past the other.
      if (merged.startDate > merged.endDate) {
        if (patch.startDate) merged.endDate = merged.startDate;
        else merged.startDate = merged.endDate;
      }
      const next = new URLSearchParams(searchParams);
      next.set('startDate', merged.startDate);
      next.set('endDate', merged.endDate);
      next.set('interval', merged.interval);
      next.set('timezone', merged.timezone);
      setSearchParams(next, { replace: true });
    },
    [parsed.params, searchParams, setSearchParams],
  );

  return { ...parsed, search: analyticsSearch(parsed.params), setRange };
}
