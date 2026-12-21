import React, { useId } from 'react';

/** Container for one preference: label + description, control right on
 * desktop / below on mobile. `htmlFor` associates the label with a
 * single control id when provided. */
export default function SettingCard({ label, description, htmlFor, children }) {
  const descId = useId();
  return (
    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="font-semibold text-slate-900">{label}</label>
        ) : (
          <div className="font-semibold text-slate-900">{label}</div>
        )}
        {description && (
          <p id={descId} className="mt-0.5 text-xs text-slate-500">{description}</p>
        )}
      </div>
      <div className="max-w-full shrink-0" aria-describedby={description ? descId : undefined}>{children}</div>
    </div>
  );
}
