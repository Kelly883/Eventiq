import React from 'react';

const STATUS = {
  synced: { icon: '✓', label: 'Synced', className: 'bg-emerald-100 text-emerald-800' },
  pending: { icon: '◷', label: 'Pending', className: 'bg-amber-100 text-amber-800' },
  error: { icon: '✕', label: 'Sync error', className: 'bg-red-100 text-red-800' },
};

/** Sync status pill; tooltip (title) + aria-label carry the detail. */
export default function SyncStatusBadge({ status = 'pending', message }) {
  const config = STATUS[status] ?? STATUS.pending;
  const detail = message ? `${config.label}: ${message}` : config.label;
  return (
    <span
      role="status"
      aria-label={detail}
      title={detail}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${config.className}`}
    >
      <span aria-hidden="true">{config.icon}</span>
      {config.label}
    </span>
  );
}
