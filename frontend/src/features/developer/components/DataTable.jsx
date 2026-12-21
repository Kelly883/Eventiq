import React from 'react';
import EmptyState from './EmptyState';
import LoadingSkeletons from './LoadingSkeletons';

/** columns: [{key,label,render?(row)}]; actions: [{label,onClick(row),disabled?(row)}];
 * pagination: {page,totalPages,onPageChange} (1-based) optional. */
export default function DataTable({ columns = [], data = [], loading = false, emptyTitle = 'Nothing here yet',
  emptyDescription, emptyActionLabel, onEmptyAction, actions = [], pagination, rowKey = (r) => r.id, caption }) {
  if (loading) return <LoadingSkeletons />;
  if (!data.length) return <EmptyState title={emptyTitle} description={emptyDescription} actionLabel={emptyActionLabel} onAction={onEmptyAction} />;
  return (
    <div>
      <div className="max-w-full overflow-x-auto">
        <table className="w-full text-left text-sm">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead><tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
            {columns.map((c) => <th key={c.key} scope="col" className="px-4 py-3">{c.label}</th>)}
            {actions.length > 0 && <th scope="col" className="px-4 py-3 text-right">Actions</th>}
          </tr></thead>
          <tbody>
            {data.map((row) => (
              <tr key={rowKey(row)} className="border-b border-slate-50">
                {columns.map((c) => <td key={c.key} className="px-4 py-3">{c.render ? c.render(row) : row[c.key] ?? '—'}</td>)}
                {actions.length > 0 && (
                  <td className="px-4 py-3"><div className="flex flex-wrap justify-end gap-2">
                    {actions.map((a) => (
                      <button key={a.label} type="button" disabled={a.disabled?.(row)} onClick={() => a.onClick(row)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">
                        {a.label}
                      </button>
                    ))}
                  </div></td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
          <button type="button" disabled={pagination.page <= 1} onClick={() => pagination.onPageChange(pagination.page - 1)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">Previous</button>
          <span aria-live="polite">Page {pagination.page} of {pagination.totalPages}</span>
          <button type="button" disabled={pagination.page >= pagination.totalPages} onClick={() => pagination.onPageChange(pagination.page + 1)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">Next</button>
        </nav>
      )}
    </div>
  );
}
