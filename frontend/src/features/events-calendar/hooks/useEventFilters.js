import { useCallback, useEffect, useMemo, useState } from 'react';

const STORAGE_KEY = 'event-calendar-filters';

function loadPersisted() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Calendar filter state (step 227); empty values are omitted from API
 * params. Filters persist to localStorage so they survive refresh;
 * clearFilters removes the persisted copy too. Explicit `initial`
 * values win over persisted ones.
 */
export function useEventFilters(initial = {}) {
  const [filters, setFiltersState] = useState(() => ({ ...loadPersisted(), ...initial }));
  useEffect(() => {
    try {
      if (Object.keys(filters).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* storage unavailable: filters still work in-memory */ }
  }, [filters]);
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
