import React from 'react';

/** Downloads a real file via onExport; shows busy state while exporting. */
const ExportButton = ({ onExport, loading, label = 'Export CSV' }) => (
  <button
    type="button"
    className="px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
    onClick={() => onExport?.()}
    disabled={loading}
  >
    {loading ? 'Exporting…' : label}
  </button>
);

export { ExportButton };
