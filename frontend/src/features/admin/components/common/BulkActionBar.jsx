import React from 'react';
/**
 * Sticky bulk-action bar. actions: [{id|action, label, destructive?, disabled?}]
 * or strings. Renders only when selectedCount > 0. Callers wire onAction
 * to real endpoints — no action is offered that the caller didn't supply.
 */
export const BulkActionBar = ({ selectedCount = 0, actions = [], onAction, onClear }) => {
  if (!selectedCount) return null;
  const normalized = actions.map((a) => (typeof a === 'string' ? { id: a, label: a } : { id: a.id ?? a.action, ...a }));
  return (
    <div className="sticky bottom-0 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-lg" role="toolbar" aria-label="Bulk actions">
      <span className="text-sm font-medium text-slate-900" aria-live="polite">{selectedCount} selected</span>
      {normalized.map((a) => (
        <button key={a.id} type="button" disabled={a.disabled} onClick={() => onAction?.(a.id)}
          className={`min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:min-h-0 ${a.destructive ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
          {a.label}</button>))}
      {onClear && (
        <button type="button" onClick={onClear} className="min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 sm:min-h-0">
          Clear selection</button>)}
    </div>);
};
export default BulkActionBar;
