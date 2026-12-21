import React from 'react';
const STATUS = {
  compliant: { dot: 'bg-green-500', label: 'Compliant' }, completed: { dot: 'bg-green-500', label: 'Compliant' }, done: { dot: 'bg-green-500', label: 'Compliant' },
  warning: { dot: 'bg-amber-500', label: 'Warning' }, attention: { dot: 'bg-amber-500', label: 'Warning' }, pending: { dot: 'bg-amber-500', label: 'Warning' },
  'non-compliant': { dot: 'bg-red-500', label: 'Non-compliant' }, failed: { dot: 'bg-red-500', label: 'Non-compliant' },
};
/** Read-only compliance checklist with X/Y summary. items or checklist prop. */
const ComplianceChecklist = ({ loading, checklist, items: itemsProp }) => {
  const items = itemsProp ?? checklist ?? [];
  if (loading && !items.length) return <div className="h-40 animate-pulse rounded bg-gray-100" aria-busy="true" role="status" aria-label="Loading checklist" />;
  const statusOf = (it) => it.complianceStatus ?? (it.done ?? it.completed ? 'compliant' : it.status ?? 'warning');
  const met = items.filter((it) => ['compliant', 'completed', 'done'].includes(statusOf(it))).length;
  return (
    <div className="rounded-lg bg-white p-4 shadow">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-gray-900">Compliance checklist</div>
        <div className="text-sm text-gray-600" aria-live="polite">{met}/{items.length} requirements met</div>
      </div>
      <div className="mt-3 space-y-2">
        {items.length === 0 ? <div className="text-sm text-gray-500">No checklist items</div> : items.map((it, idx) => {
          const s = STATUS[statusOf(it)] ?? STATUS.warning;
          const checked = it.lastCheckedAt ?? it.lastChecked ?? it.checkedAt;
          return (
            <div key={it.id ?? idx} className="flex items-start gap-3 text-sm">
              <span aria-hidden className={`mt-1.5 h-3 w-3 shrink-0 rounded-full ${s.dot}`} />
              <div className="flex-1">
                <div className="text-gray-900">{it.title ?? it.name ?? it.label ?? 'Item'}</div>
                {it.description && <div className="text-gray-500">{it.description}</div>}
                {checked && <div className="text-xs text-gray-400">Last checked {new Date(checked).toLocaleString()}</div>}
              </div>
              <span className="text-xs font-medium text-gray-600">{s.label}</span>
            </div>);
        })}
      </div>
    </div>);
};
export { ComplianceChecklist };
export default ComplianceChecklist;
