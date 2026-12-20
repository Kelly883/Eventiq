import React, { useMemo, useState } from 'react';
import { EmptyState } from './EmptyState';
import { ErrorBanner } from './ErrorBanner';
import { TableRowSkeleton } from './LoadingSkeletons';
import { ExpandableRowDetails } from './ExpandableRowDetails';
import { BulkActionBar } from './BulkActionBar';
/**
 * Reusable admin table: sorting, text filtering, expandable rows,
 * pagination (controlled or internal), bulk selection.
 * columns: [{key, label|header, value?(row), render?(row), sortable?}]
 * pagination: {page|currentPage, totalPages|lastPage, onPageChange?}
 */
export const AdminTable = ({
  columns = [], data = [], rows, isLoading, loading, error, onRetry,
  onRowExpand, onBulkAction, bulkActions, pagination, type,
  filterPlaceholder = 'Filter…', emptyTitle = 'No records', getRowId = (r) => r.id,
}) => {
  const allRows = rows ?? data;
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [internalPage, setInternalPage] = useState(1);
  const page = pagination?.page ?? pagination?.currentPage ?? internalPage;
  const totalPages = pagination?.totalPages ?? pagination?.lastPage ?? 1;
  const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key]);
  const visible = useMemo(() => {
    let out = allRows;
    if (filter.trim()) {
      const needle = filter.trim().toLowerCase();
      out = out.filter((row) => columns.some((c) => String(valueOf(c, row) ?? '').toLowerCase().includes(needle)));
    }
    if (sort.key) {
      const col = columns.find((c) => c.key === sort.key);
      if (col) out = [...out].sort((a, b) => {
        const [x, y] = [valueOf(col, a), valueOf(col, b)];
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))) * sort.dir;
      });
    }
    return out;
  }, [allRows, filter, sort, columns]);
  const goPage = (p) => {
    const next = Math.min(Math.max(1, p), totalPages);
    if (pagination?.onPageChange) pagination.onPageChange(next); else setInternalPage(next);
  };
  const toggleSelect = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allSelected = visible.length > 0 && visible.every((r) => selected.has(getRowId(r)));
  if (isLoading ?? loading) return <TableRowSkeleton />;
  return (
    <div className="space-y-3">
      {error && <ErrorBanner error={error} onRetry={onRetry} />}
      <div>
        <label className="sr-only" htmlFor="admin-table-filter">Filter table</label>
        <input id="admin-table-filter" type="search" value={filter} placeholder={filterPlaceholder}
          onChange={(e) => setFilter(e.target.value)}
          className="min-h-[44px] w-full max-w-sm rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </div>
      {!visible.length ? <EmptyState title={emptyTitle} description={filter ? 'No rows match the filter.' : undefined} illustration="search" /> : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full">
            <thead><tr className="bg-slate-50">
              {bulkActions?.length > 0 && (
                <th className="p-3"><label className="sr-only" htmlFor="admin-table-select-all">Select all rows</label>
                  <input id="admin-table-select-all" type="checkbox" checked={allSelected} className="h-4 w-4 accent-indigo-600"
                    onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map(getRowId)))} /></th>)}
              <th className="p-3"><span className="sr-only">Expand</span></th>
              {columns.map((c) => (
                <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                  className="p-3 text-left text-xs font-medium uppercase tracking-wide text-slate-600">
                  {c.sortable === false ? (c.label ?? c.header) : (
                    <button type="button" aria-label={`Sort by ${c.label ?? c.header}`}
                      onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? -s.dir : 1 }))}
                      className="hover:text-slate-900">
                      {c.label ?? c.header}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>)}
                </th>))}
            </tr></thead>
            <tbody>
              {visible.map((row) => {
                const id = getRowId(row);
                const open = expanded === id;
                return (
                  <React.Fragment key={id}>
                    <tr className="border-t border-slate-100 hover:bg-slate-50">
                      {bulkActions?.length > 0 && (
                        <td className="p-3"><label className="sr-only" htmlFor={`admin-row-${id}`}>Select row {id}</label>
                          <input id={`admin-row-${id}`} type="checkbox" checked={selected.has(id)}
                            onChange={() => toggleSelect(id)} className="h-4 w-4 accent-indigo-600" /></td>)}
                      <td className="p-3">
                        <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} row ${id}`}
                          onClick={() => { setExpanded(open ? null : id); onRowExpand?.(row, !open); }}
                          className="min-h-[44px] min-w-[44px] rounded bg-slate-100 px-2 text-xs sm:min-h-0 sm:min-w-0">{open ? '−' : '+'}</button>
                      </td>
                      {columns.map((c) => (
                        <td key={c.key} className="p-3 text-sm text-slate-900">
                          {c.render ? c.render(row) : String(valueOf(c, row) ?? '—')}</td>))}
                    </tr>
                    {open && (
                      <tr className="border-t border-slate-100"><td colSpan={columns.length + 2} className="p-3">
                        <ExpandableRowDetails data={row} type={type} /></td></tr>)}
                  </React.Fragment>);
              })}
            </tbody>
          </table>
        </div>)}
      {totalPages > 1 && (
        <nav className="flex items-center gap-2 text-sm" aria-label="Table pagination">
          <button type="button" disabled={page <= 1} onClick={() => goPage(page - 1)}
            className="min-h-[44px] rounded-lg border px-3 py-1.5 disabled:opacity-50 sm:min-h-0">Previous</button>
          <span aria-live="polite">Page {page} of {totalPages}</span>
          <button type="button" disabled={page >= totalPages} onClick={() => goPage(page + 1)}
            className="min-h-[44px] rounded-lg border px-3 py-1.5 disabled:opacity-50 sm:min-h-0">Next</button>
        </nav>)}
      <BulkActionBar selectedCount={selected.size} actions={bulkActions ?? []}
        onClear={() => setSelected(new Set())}
        onAction={(action) => onBulkAction?.(action, [...selected])} />
    </div>);
};
export default AdminTable;
