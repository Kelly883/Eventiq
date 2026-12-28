import React from 'react';

/**
 * A beautiful, visually balanced empty-state component.
 * Follows our design principles with spacious layout, clean colors, and micro-actions.
 */
const DefaultIcon = (
  <svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" /></svg>
);

export const EmptyState = ({
  icon = DefaultIcon, // custom React element
  title = 'No records found',
  description = 'There are no items to display at the moment.',
  actionLabel,
  onAction,
  className = '',
}) => {
  return (
    <div className={`flex flex-col items-center justify-center p-8 md:p-12 text-center bg-white border border-slate-100 rounded-2xl shadow-sm ${className}`}>
      {/* Icon frame */}
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-50 text-3xl mb-4 border border-slate-100 shadow-sm transition-transform hover:scale-105 duration-200">
        {icon}
      </div>

      {/* Typography */}
      <h3 className="text-lg font-bold text-slate-900 tracking-tight">{title}</h3>
      <p className="mt-2 text-sm text-slate-500 max-w-sm leading-relaxed">{description}</p>

      {/* Optional action */}
      {actionLabel && onAction && (
        <button
          onClick={onAction}
          className="mt-6 inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 rounded-lg shadow-md shadow-indigo-100/60 border border-indigo-600 hover:border-indigo-700 transition-all cursor-pointer"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
};

export default EmptyState;
