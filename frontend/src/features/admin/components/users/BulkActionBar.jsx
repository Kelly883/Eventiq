import React from 'react';

// No bulk user actions exist in the API; this bar reports the loaded count
// and offers a refresh instead of pretending to approve/reject selections.
export const BulkActionBar = ({ loading, total, onRefresh }) => (
  <div className="flex items-center gap-3">
    <span className="text-sm text-gray-600">{total ?? 0} users</span>
    <button
      type="button"
      disabled={loading}
      onClick={() => onRefresh?.()}
      className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm disabled:opacity-50"
    >
      Refresh
    </button>
  </div>
);
