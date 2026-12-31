import React, { useMemo, useState } from 'react';
/** Action category colours: blue user, green system, orange admin, red error. */
export const actionCategory = (log) => {
  if (log.status === 'failure' || log.status === 'failed' || log.errorMessage) return 'error';
  const action = String(log.action ?? '');
  if (/^(admin|compliance)[._]/.test(action) || action.includes('admin_')) return 'admin';
  if (!log.userId && !log.performedByName && !log.performedByEmail) return 'system';
  if (['system', 'job', 'queue', 'scheduler'].includes(String(log.source ?? '').toLowerCase())) return 'system';
  return 'user';
};
const CATEGORY_CLASS = {
  user: 'bg-blue-100 text-blue-800', system: 'bg-green-100 text-green-800',
  admin: 'bg-orange-100 text-orange-800', error: 'bg-red-100 text-red-800',
};
const COLUMNS = [
  { key: 'createdAt', label: 'Timestamp', value: (l) => l.createdAt ?? '' },
  { key: 'action', label: 'Action', value: (l) => l.action ?? '' },
  { key: 'actor', label: 'Actor', value: (l) => l.performedByEmail ?? l.performedByName ?? 'System' },
  { key: 'targetType', label: 'Target type', value: (l) => l.targetType ?? '' },
  { key: 'targetId', label: 'Target ID', value: (l) => l.targetId ?? '' },
  { key: 'status', label: 'Status', value: (l) => l.status ?? '' },
  { key: 'metadata', label: 'Metadata', value: (l) => l.description ?? '' },
];
export const humanizeAction = (a) => String(a ?? '—').replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());
const STATUS = { success: ['Succeeded','bg-emerald-100 text-emerald-800'], failure: ['Failed','bg-rose-100 text-rose-800'], failed: ['Failed','bg-rose-100 text-rose-800'], warning: ['Warning','bg-amber-100 text-amber-800'], pending: ['Pending','bg-slate-100 text-slate-700'] };
export const relativeTime = (iso) => { const t=new Date(iso).getTime(); if(!Number.isFinite(t)) return '—'; const s=Math.round((Date.now()-t)/1000); if(s<60) return 'Just now'; const m=Math.round(s/60); if(m<60) return `${m} minute${m===1?'':'s'} ago`; const h=Math.round(m/60); if(h<24) return `${h} hour${h===1?'':'s'} ago`; const d=Math.round(h/24); if(d<30) return `${d} day${d===1?'':'s'} ago`; return new Date(iso).toLocaleDateString(); };
const SENSITIVE = /password|secret|token|api[_-]?key|authorization|cookie|credential|private/i;
export const redactSensitive = (v) => Array.isArray(v) ? v.map(redactSensitive) : v && typeof v==='object' ? Object.fromEntries(Object.entries(v).map(([k,val])=>[k, SENSITIVE.test(k)?'[redacted]':redactSensitive(val)])) : v;
const metadataSummary = (l) => {
  if (l.description) return l.description;
  const meta = l.metadata && typeof l.metadata === 'object' ? Object.keys(l.metadata).filter((k) => l.metadata[k] != null) : [];
  return meta.length ? meta.slice(0, 3).join(', ') : '—';
};
const AuditLogsTable = ({ loading, logs = [], selectedIds, setSelectedIds, onRowClick, onSort, onExpand, detailLog = null, detailLoading = false, detailError = null, hasActiveFilters = false, onClearFilters }) => {
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [expanded, setExpanded] = useState(null);
  const rows = useMemo(() => {
    if (!sort.key) return logs;
    const col = COLUMNS.find((c) => c.key === sort.key);
    return [...logs].sort((a, b) => String(col.value(a)).localeCompare(String(col.value(b))) * sort.dir);
  }, [logs, sort]);
  if (loading && !logs.length) return (
    <div className="space-y-2 p-4" role="status" aria-label="Loading audit logs" aria-busy="true">
      {[0, 1, 2, 3].map((i) => <div key={i} className="h-10 animate-pulse rounded bg-gray-100" />)}
    </div>);
  if (!rows.length) return hasActiveFilters ? (
    <div className="p-10 text-center"><p className="text-sm font-medium text-slate-700">No audit logs match these filters.</p>
    <p className="mt-1 text-sm text-slate-500">Try widening the date range or clearing a filter.</p>
    {onClearFilters && <button type="button" onClick={onClearFilters} className="mt-4 min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">Clear filters</button>}</div>
  ) : (
    <div className="p-10 text-center"><p className="text-sm font-medium text-slate-700">No audit logs yet.</p>
    <p className="mt-1 text-sm text-slate-500">Platform activity will appear here as it happens.</p></div>);
  const isChecked = (id) => (selectedIds || []).includes(id);
  return (
    <div className="overflow-x-auto">
    <table className="w-full min-w-[760px] text-sm" aria-label="Audit logs">
      <thead><tr className="border-b text-left text-gray-500">
        <th scope="col" className="px-2 py-3"><span className="sr-only">Select</span></th>
        <th scope="col" className="px-2 py-3"><span className="sr-only">Expand</span></th>
        {COLUMNS.map((c) => (
          <th scope="col" key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined} className={`px-2 py-3 ${c.key==='targetType'?'hidden md:table-cell':c.key==='metadata'?'hidden lg:table-cell':''}`}>
            <button type="button" aria-label={`Sort by ${c.label}`} className="inline-flex min-h-[44px] items-center hover:text-gray-900"
              onClick={() => { const next = { key: c.key, dir: sort.key === c.key ? -sort.dir : 1 }; setSort(next); onSort?.(next.key, next.dir === 1 ? 'asc' : 'desc'); }}>
              {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>
          </th>))}
      </tr></thead>
      <tbody>
        {rows.map((l) => {
          const open = expanded === l.id;
          const category = actionCategory(l);
          return (
            <React.Fragment key={l.id}>
            <tr className="border-b hover:bg-gray-50" onClick={() => onRowClick?.(l)}>
              <td className="px-2 py-2">
                <label className="sr-only" htmlFor={`audit-select-${l.id}`}>Select log {l.id}</label>
                <input id={`audit-select-${l.id}`} type="checkbox" checked={isChecked(l.id)} className="h-5 w-5 accent-indigo-600"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const next = new Set(selectedIds || []);
                    if (e.target.checked) next.add(l.id); else next.delete(l.id);
                    setSelectedIds?.(Array.from(next));
                  }} />
              </td>
              <td className="px-2 py-2">
                <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} log ${l.id}`}
                  onClick={(e) => { e.stopPropagation(); const next = open ? null : l.id; setExpanded(next); onExpand?.(next); }}
                  className="min-h-[44px] min-w-[44px] rounded bg-slate-100 px-2 text-xs">{open ? '−' : '+'}</button>
              </td>
              <td className="whitespace-nowrap px-2 py-2"><span className="block font-medium text-slate-700">{l.createdAt ? relativeTime(l.createdAt) : '—'}</span><span className="block text-xs text-gray-500">{l.createdAt ? new Date(l.createdAt).toLocaleString() : ''}</span></td>
              <td className="px-2 py-2"><span data-category={category} className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${CATEGORY_CLASS[category]}`}>{humanizeAction(l.action)}</span><span className="mt-0.5 block font-mono text-[11px] text-gray-400">{l.action ?? ''}</span></td>
              <td className="px-2 py-2"><span className="block font-medium text-slate-700">{l.performedByName ?? (l.performedByEmail ? l.performedByEmail : 'System')}</span>{l.performedByName && l.performedByEmail && <span className="block text-xs text-gray-500">{l.performedByEmail}</span>}</td>
              <td className="hidden px-2 py-2 text-gray-600 md:table-cell">{l.targetType ? humanizeAction(l.targetType) : '—'}</td>
              <td className="max-w-[160px] truncate px-2 py-2 text-gray-600" title={l.targetId ?? undefined}>{l.targetId ?? '—'}</td>
              <td className="px-2 py-2">{(() => { const [label, cls] = STATUS[String(l.status ?? '').toLowerCase()] ?? [humanizeAction(l.status), 'bg-slate-100 text-slate-700']; return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{label}</span>; })()}</td>
              <td className="hidden max-w-[220px] break-words px-2 py-2 text-gray-500 lg:table-cell" title={metadataSummary(l)}>{metadataSummary(l)}</td>
            </tr>
            {open && (
              <tr className="border-b bg-slate-50"><td colSpan={9} className="px-4 py-3">
                {detailLoading && <p className="mb-2 text-sm text-gray-500" role="status">Loading full details…</p>}
                {detailError && <p className="mb-2 text-sm text-red-700" role="alert">{detailError} Showing list data.</p>}
                <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
                  <div><dt className="font-medium text-gray-600">Classification</dt><dd>{(detailLog?.id === l.id ? detailLog.complianceClassification : null) ?? l.complianceClassification ?? '—'}</dd></div>
                  <div><dt className="font-medium text-gray-600">Target name</dt><dd>{(detailLog?.id === l.id ? detailLog.targetName : null) ?? l.targetName ?? '—'}</dd></div>
                  <div><dt className="font-medium text-gray-600">IP address</dt><dd>{(detailLog?.id === l.id ? detailLog.ipAddress : null) ?? l.ipAddress ?? '—'}</dd></div>
                  <div><dt className="font-medium text-gray-600">Source</dt><dd>{(detailLog?.id === l.id ? detailLog.source : null) ?? l.source ?? '—'}</dd></div>
                  <div><dt className="font-medium text-gray-600">Retention</dt><dd>{l.retentionDate ? new Date(l.retentionDate).toLocaleDateString() : '—'}</dd></div>
                  {l.errorMessage && <div className="col-span-2"><dt className="font-medium text-gray-600">Error</dt><dd className="break-words text-red-700">{l.errorMessage}</dd></div>}
                  {l.description && <div className="col-span-2 md:col-span-3"><dt className="font-medium text-gray-600">Description</dt><dd className="break-words">{l.description}</dd></div>}
                  {l.changedFields && Object.keys(l.changedFields).length > 0 && (
                    <div className="col-span-2 md:col-span-3"><dt className="font-medium text-gray-600">Changed fields</dt>
                      <dd><pre className="overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(redactSensitive(l.changedFields), null, 2)}</pre></dd></div>)}
                </dl>
              </td></tr>)}
            </React.Fragment>);
        })}
      </tbody>
    </table>
    </div>);
};
export { AuditLogsTable };
export default AuditLogsTable;
