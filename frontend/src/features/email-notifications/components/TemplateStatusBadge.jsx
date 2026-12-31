import React from 'react';
/** PRD 179 active/inactive badge; button only when onToggle supplied. */
const TemplateStatusBadge = ({ isActive, onToggle, disabled = false }) => {
  const cls = `inline-flex min-h-[28px] items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`;
  if (!onToggle) return <span className={cls}>{isActive ? 'Active' : 'Inactive'}</span>;
  return (<button type="button" onClick={onToggle} disabled={disabled} aria-pressed={Boolean(isActive)} title="Toggle active state" className={`${cls} min-h-[44px] px-3 disabled:opacity-50`}>{isActive ? 'Active' : 'Inactive'}</button>);
};
export default TemplateStatusBadge;
