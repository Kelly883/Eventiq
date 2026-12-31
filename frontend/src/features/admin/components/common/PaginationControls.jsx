import React from 'react';
import { PER_PAGE_OPTIONS, pageWindow } from '../../utils/pagination';

/**
 * Pagination bar for admin lists. Renders nothing when there is a
 * single page and no per-page choice to make, but always shows the
 * "Showing X–Y of Z" count when total is known so admins can tell a
 * filtered subset from the whole table.
 */
export const PaginationControls = ({
  page,
  lastPage,
  perPage,
  total,
  onPageChange,
  onPerPageChange,
  disabled = false,
  label = 'Pagination',
}) => {
  if (!total && lastPage <= 1) return null;
  const from = total === 0 ? 0 : (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  // Current-page colours must REPLACE, not append to, the base
  // bg-white/text-gray-900: Tailwind resolves same-specificity
  // conflicts by stylesheet order, so appended bg-gray-900 lost to
  // bg-white while text-white won — white-on-white, invisible "1".
  const btn =
    'min-h-[44px] inline-flex items-center justify-center min-w-9 px-2.5 py-1.5 rounded border text-sm disabled:opacity-50 disabled:cursor-not-allowed';
  const btnIdle = `${btn} border-gray-300 bg-white text-gray-900 hover:bg-gray-50`;
  const btnCurrent = `${btn} border-gray-900 bg-gray-900 font-semibold text-white hover:bg-gray-900`;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-3 py-3 text-sm text-gray-600">
      <span aria-live="polite">
        Showing {from}–{to} of {total}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className={btnIdle}
          disabled={disabled || page <= 1}
          onClick={() => onPageChange?.(page - 1)}
          aria-label="Previous page"
        >
          Previous
        </button>
        {pageWindow(page, lastPage).map((p, i) =>
          p === '…' ? (
            <span key={`gap-${i}`} className="px-1" aria-hidden="true">
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              className={p === page ? btnCurrent : btnIdle}
              disabled={disabled}
              aria-current={p === page ? 'page' : undefined}
              aria-label={`Page ${p}`}
              onClick={() => onPageChange?.(p)}
            >
              {p}
            </button>
          ),
        )}
        <button
          type="button"
          className={btnIdle}
          disabled={disabled || page >= lastPage}
          onClick={() => onPageChange?.(page + 1)}
          aria-label="Next page"
        >
          Next
        </button>
      </div>
      {onPerPageChange && (
        <label className="flex items-center gap-2">
          Per page
          <select
            className="min-h-[44px] border border-gray-300 rounded px-2 py-1.5 text-sm bg-white"
            value={perPage}
            disabled={disabled}
            onChange={(e) => onPerPageChange(Number(e.target.value))}
            aria-label="Rows per page"
          >
            {PER_PAGE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
    </nav>
  );
};
