import React, { useState } from 'react';
import { payoutService } from '../services';
/**
 * Export payout history as CSV or PDF. With `payouts` rows, generates
 * client-side; otherwise fetches GET /admin/settlements/export rows.
 */
const ExportButton = ({ payouts, format: initialFormat = 'csv', filename, filters, onError }) => {
  const [format, setFormat] = useState(initialFormat);
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await payoutService.exportPayouts(filters ?? {}, { format, filename, payouts });
    } catch (err) {
      if (onError) onError(err); else console.error('Export failed:', err);
    } finally { setExporting(false); }
  };
  return (
    <span className="inline-flex max-w-full flex-wrap items-stretch gap-1">
      <label className="sr-only" htmlFor="payout-export-format">Export format</label>
      <select id="payout-export-format" value={format} onChange={(e) => setFormat(e.target.value)}
        className="min-h-[44px] rounded-md border px-2 py-2 text-sm sm:min-h-0">
        <option value="csv">CSV</option>
        <option value="pdf">PDF</option>
      </select>
      <button type="button" onClick={handleExport} disabled={exporting} aria-busy={exporting}
        className="min-h-[44px] rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 sm:min-h-0">
        {exporting ? 'Exporting…' : `Export ${format.toUpperCase()}`}
      </button>
    </span>);
};
export default ExportButton;
