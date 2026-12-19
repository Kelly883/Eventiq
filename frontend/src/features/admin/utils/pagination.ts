/**
 * Normalize the several pagination envelopes the admin API uses:
 *  - { data, currentPage, lastPage, perPage, total }      (admin resources)
 *  - { data, meta: { current_page, last_page, per_page, total } } (Laravel)
 *  - { data, meta: { total, page, perPage } }             (compliance)
 *  - { requests, total, page, limit }                     (role requests)
 * Missing fields are derived from total/perPage so the UI can always
 * render controls; nothing is invented beyond that arithmetic.
 */
export interface AdminPagination {
  total: number;
  perPage: number;
  currentPage: number;
  lastPage: number;
}

export function normalizePagination(
  response: Record<string, any> | null | undefined,
  fallback: { total?: number; perPage?: number; page?: number } = {},
): AdminPagination {
  const meta = response?.meta ?? {};
  const total = Number(response?.total ?? meta.total ?? fallback.total ?? 0) || 0;
  const perPage =
    Number(response?.perPage ?? response?.per_page ?? response?.limit ?? meta.perPage ?? meta.per_page ?? fallback.perPage ?? 20) || 20;
  const currentPage =
    Number(response?.currentPage ?? response?.current_page ?? response?.page ?? meta.currentPage ?? meta.current_page ?? meta.page ?? fallback.page ?? 1) || 1;
  const derivedLast = perPage > 0 ? Math.max(1, Math.ceil(total / perPage)) : 1;
  const lastPage =
    Number(response?.lastPage ?? response?.last_page ?? meta.lastPage ?? meta.last_page ?? derivedLast) || derivedLast;
  return {
    total,
    perPage,
    currentPage: Math.min(Math.max(1, currentPage), Math.max(1, lastPage)),
    lastPage: Math.max(1, lastPage),
  };
}

/** Compact page-number window: [1, '…', 4, 5, 6, '…', 20]. */
export function pageWindow(currentPage: number, lastPage: number, radius = 2): Array<number | '…'> {
  const pages: Array<number | '…'> = [];
  for (let p = 1; p <= lastPage; p += 1) {
    if (p === 1 || p === lastPage || Math.abs(p - currentPage) <= radius) {
      pages.push(p);
    } else if (pages[pages.length - 1] !== '…') {
      pages.push('…');
    }
  }
  return pages;
}

export const PER_PAGE_OPTIONS = [10, 20, 50, 100];

export function clampPage(value: unknown, lastPage = Number.POSITIVE_INFINITY): number {
  const page = Number.parseInt(String(value), 10);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(page, lastPage);
}

export function clampPerPage(value: unknown, fallback = 20): number {
  const perPage = Number.parseInt(String(value), 10);
  return PER_PAGE_OPTIONS.includes(perPage) ? perPage : fallback;
}
