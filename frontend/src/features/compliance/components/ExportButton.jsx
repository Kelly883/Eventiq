import React, { useState } from 'react';
/**
 * Audit-log export with format dropdown (CSV/JSON — both streamed by
 * the backend), progress indicator, disabled while exporting.
 * onExport(format) legacy; or filters + onExportStart/onExportComplete.
 */
const ExportButton = ({ filters, onExport, onExportStart, onExportComplete, loading, label, disabled = false, disabledReason }) => {
  const [format, setFormat] = useState('csv');
  const [exporting, setExporting] = useState(false);
  const busy = (loading ?? exporting) || disabled;
  const handle = async () => {
    if (busy) return;
    setExporting(true);
    onExportStart?.(format);
    try {
      const result = await onExport?.(format, filters);
      onExportComplete?.(result);
    } catch (err) {
      onExportComplete?.(null, err);
      if (!onExportComplete) throw err;
    } finally { setExporting(false); }
  };
  return (
    <span className="inline-flex flex-col gap-1">
      <span className="inline-flex items-stretch gap-1">
        <label className="sr-only" htmlFor="audit-export-format">Export format</label>
        <select id="audit-export-format" value={format} onChange={(e) => setFormat(e.target.value)} disabled={busy}
          className="min-h-[44px] rounded border px-2 py-2 text-sm sm:min-h-0">
          <option value="csv">CSV</option><option value="json">JSON</option>
        </select>
        <button type="button" onClick={handle} disabled={busy} aria-busy={loading ?? exporting} title={disabled ? disabledReason : undefined}
          className="min-h-[44px] rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 hover:bg-gray-50 disabled:opacity-50 sm:min-h-0">
          {busy ? 'Exporting…' : (label ?? `Export ${format.toUpperCase()}`)}
        </button>
      </span>
      {busy && <span role="progressbar" aria-label="Export in progress" className="h-1 w-full overflow-hidden rounded bg-slate-200">
        <span className="block h-full w-1/2 animate-pulse bg-indigo-500" /></span>}
    </span>);
};
export { ExportButton };
export default ExportButton;
