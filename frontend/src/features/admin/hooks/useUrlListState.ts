import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { clampPage, clampPerPage } from '../utils/pagination';

/**
 * List state (filters + page + perPage) backed by the URL query string,
 * so page 2 is reachable, shareable and survives reload/back.
 *
 * defaults: { page: 1, perPage: 20, search: '', status: '', ... }
 * Values equal to their default (or empty) are omitted from the URL.
 * Changing any filter other than page resets to page 1. Text typing
 * should pass { replace: true } to avoid flooding browser history.
 */
export function useUrlListState<T extends Record<string, string | number>>(defaults: T) {
  const [searchParams, setSearchParams] = useSearchParams();

  const values = useMemo(() => {
    const out: Record<string, string | number> = {};
    for (const [key, fallback] of Object.entries(defaults)) {
      const raw = searchParams.get(key);
      if (key === 'page') out[key] = clampPage(raw ?? fallback);
      else if (key === 'perPage') out[key] = clampPerPage(raw ?? fallback, Number(fallback) || 20);
      else out[key] = raw ?? fallback;
    }
    return out;
    // defaults is a literal at call sites; key set is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const setValues = useCallback(
    (patch: Partial<T>, { replace = false }: { replace?: boolean } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const touchesFilter = Object.keys(patch).some((k) => k !== 'page');
          const merged: Record<string, unknown> = { ...patch };
          if (touchesFilter && !('page' in patch) && 'page' in defaults) merged.page = 1;
          // Finding #83: never write an unbounded page into the URL.
          if ('page' in merged) merged.page = clampPage(merged.page);
          for (const [key, value] of Object.entries(merged)) {
            if (value === '' || value === null || value === undefined || value === defaults[key]) {
              next.delete(key);
            } else {
              next.set(key, String(value));
            }
          }
          return next;
        },
        { replace },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setSearchParams],
  );

  const setPage = useCallback((page: number) => setValues({ page } as unknown as Partial<T>), [setValues]);
  const setPerPage = useCallback((perPage: number) => setValues({ perPage, page: 1 } as unknown as Partial<T>), [setValues]);

  return { values: values as T, setValues, setPage, setPerPage };
}
