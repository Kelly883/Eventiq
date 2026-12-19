import React, { useState } from 'react';

/**
 * Pick a report definition (by code) + optional date range and generate.
 * onGenerate(reportCode, filters) — filters use the backend's
 * created_from/created_to keys and are omitted when blank.
 */
const ReportGenerator = ({ loading, definitions = [], reports, selectedReportCode, selectedReportId, onSelect, onGenerate }) => {
  const options = definitions.length ? definitions : (reports ?? []).map((r) => ({
    code: r.code ?? r.report_code ?? r.id,
    name: r.name ?? r.title ?? r.code ?? r.report_code ?? 'Report',
    description: r.description ?? '',
  })).filter((d) => d.code);
  const selected = selectedReportCode ?? selectedReportId ?? '';
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [rangeError, setRangeError] = useState(null);
  const selectedDef = options.find((d) => d.code === selected);

  const handleGenerate = () => {
    if (createdFrom && createdTo && createdFrom > createdTo) {
      setRangeError('Start date must be on or before the end date.');
      return;
    }
    setRangeError(null);
    const filters = {};
    if (createdFrom) filters.created_from = createdFrom;
    if (createdTo) filters.created_to = createdTo;
    onGenerate?.(selected, filters);
  };

  return (
    <div className="bg-white shadow rounded-lg p-4">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-gray-900">Generate a report</div>
          <div className="text-sm text-gray-500 mt-1">Generation runs asynchronously; download it from the generations list once ready</div>
          {selectedDef?.description && <div className="text-sm text-gray-500 mt-1">{selectedDef.description}</div>}
        </div>
        <div className="flex gap-2 flex-wrap items-end">
          <label className="text-xs text-gray-500">
            Report
            <select aria-label="Report" className="block border rounded px-3 py-2 text-sm mt-1" value={selected} onChange={(e) => onSelect?.(e.target.value)} disabled={loading}>
              {options.length === 0 && <option value="">No reports available</option>}
              {options.map((d) => (
                <option key={d.code} value={d.code}>{d.name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-gray-500">
            From
            <input aria-label="Created from" type="date" className="block border rounded px-3 py-2 text-sm mt-1" value={createdFrom} onChange={(e) => setCreatedFrom(e.target.value)} disabled={loading} />
          </label>
          <label className="text-xs text-gray-500">
            To
            <input aria-label="Created to" type="date" className="block border rounded px-3 py-2 text-sm mt-1" value={createdTo} onChange={(e) => setCreatedTo(e.target.value)} disabled={loading} />
          </label>
          <button type="button" className="px-3 py-2 rounded bg-gray-900 text-white text-sm disabled:opacity-50" disabled={loading || !selected || !options.length} onClick={handleGenerate}>
            {loading ? 'Generating…' : 'Generate'}
          </button>
        </div>
      </div>
      {rangeError && <p role="alert" className="mt-2 text-sm text-red-600">{rangeError}</p>}
    </div>
  );
};

export { ReportGenerator };
