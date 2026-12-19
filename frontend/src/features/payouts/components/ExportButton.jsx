import React, { useState } from 'react';
import { payoutService } from '../services';

// Downloads a real CSV built from GET /admin/settlements/export rows.
const ExportButton = ({ filters, onError }) => {
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await payoutService.exportPayouts(filters);
    } catch (err) {
      if (onError) onError(err);
      else console.error('Export failed:', err);
    } finally {
      setExporting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleExport}
      disabled={exporting}
      className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50"
    >
      {exporting ? 'Exporting…' : 'Export CSV'}
    </button>
  );
};

export default ExportButton;
