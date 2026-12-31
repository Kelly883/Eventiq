import React from 'react';

/**
 * PRD 211 bulk suspend/unsuspend. Selection + reason live on the
 * page; this bar renders counts, the reason field (required to
 * suspend), and the actions. Results are reported per item by the
 * page — partial failure is never hidden.
 */
export const BulkActionBar = ({
  loading,
  total,
  onRefresh,
  selectedCount = 0,
  reason = '',
  onReasonChange,
  onBulkSuspend,
  onBulkUnsuspend,
  onClearSelection,
  bulkBusy = false,
  bulkResult = '',
}) => (
  <div className="flex flex-wrap items-center gap-3">
    <span className="text-sm text-gray-600">{total ?? 0} users</span>
    <button
      type="button"
      disabled={loading}
      onClick={() => onRefresh?.()}
      className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-gray-900 text-sm disabled:opacity-50"
    >
      Refresh
    </button>
    {selectedCount > 0 && (
      <>
        <span className="text-sm font-medium text-indigo-900" role="status">
          {selectedCount} selected
        </span>
        <label className="sr-only" htmlFor="bulk-suspend-reason">Reason for bulk action</label>
        <input
          id="bulk-suspend-reason"
          value={reason}
          onChange={(e) => onReasonChange?.(e.target.value)}
          placeholder="Reason (required to suspend)"
          className="min-h-[44px] rounded border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <button
          type="button"
          disabled={bulkBusy || !reason.trim()}
          onClick={() => onBulkSuspend?.()}
          className="min-h-[44px] inline-flex items-center justify-center rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
        >
          {bulkBusy ? 'Working…' : 'Bulk suspend'}
        </button>
        <button
          type="button"
          disabled={bulkBusy}
          onClick={() => onBulkUnsuspend?.()}
          className="min-h-[44px] inline-flex items-center justify-center rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Bulk unsuspend
        </button>
        <button
          type="button"
          disabled={bulkBusy}
          onClick={() => onClearSelection?.()}
          className="min-h-[44px] inline-flex items-center justify-center rounded bg-white border px-3 py-1.5 text-sm text-gray-900 disabled:opacity-50"
        >
          Clear selection
        </button>
      </>
    )}
    {bulkResult && (
      <span className="w-full text-sm text-gray-700" role="status">{bulkResult}</span>
    )}
  </div>
);
