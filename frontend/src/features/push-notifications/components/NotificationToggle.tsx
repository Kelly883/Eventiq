import React from 'react';
export interface NotificationToggleProps {
  label: string; description?: string; checked: boolean;
  onChange: (checked: boolean) => void; disabled?: boolean; loading?: boolean;
}
/** PRD 180 toggle row; same switch styling as notification settings. */
export const NotificationToggle: React.FC<NotificationToggleProps> = ({ label, description, checked, onChange, disabled = false, loading = false }) => {
  if (loading) return <div role="status" aria-label={`Loading ${label}`} className="flex items-center justify-between gap-4 py-4"><div className="h-5 w-40 animate-pulse rounded bg-slate-100" /><div className="h-6 w-11 animate-pulse rounded-full bg-slate-100" /></div>;
  return (
    <div className="flex items-start justify-between gap-4 py-4">
      <div>
        <div className="text-sm font-medium text-slate-800">{label}</div>
        {description && <div className="mt-0.5 text-xs text-slate-500">{description}</div>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${checked ? 'bg-indigo-600' : 'bg-slate-200'} ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
        <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
      </button>
    </div>
  );
};
export default NotificationToggle;
