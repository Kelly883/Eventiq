import { useCallback, useMemo, useState } from 'react';

/** Calendar filter state; empty values are omitted from API params. */
export function useEventFilters(initial = {}) {
  const [filters, setFiltersState] = useState(initial);
  const setFilters = useCallback((next) => {
    setFiltersState((prev) =>
      typeof next === 'function' ? next(prev) : { ...prev, ...next },
    );
  }, []);
  const clearFilters = useCallback(() => setFiltersState({}), []);
  const apiParams = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(filters).filter(([, v]) => v !== '' && v != null),
      ),
    [filters],
  );
  return { filters, setFilters, clearFilters, apiParams };
}
