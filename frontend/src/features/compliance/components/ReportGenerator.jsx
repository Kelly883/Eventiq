import React, { useState } from 'react';
import { complianceErrorMessage } from '../utils/complianceErrors';
export const REPORT_TYPES = [
  ['data_access', 'Data access'], ['user_activity', 'User activity'],
  ['payment_audit', 'Payment audit'], ['refund_audit', 'Refund audit'],
  ['data_retention', 'Data retention'], ['incident_report', 'Incident report'],
];
/**
 * Generate a compliance report. Two real backend paths:
 *  - report type (PRD): POST {reportType,startDate,endDate,classification,format:csv}
 *  - definition code: POST {reportCode, filters:{created_from,created_to}}
 * Server generates CSV only — PDF/JSON are shown disabled, never faked.
 * onGenerate(payload) receives {reportType,...} or (code, filters) legacy
 * via onGenerateDefinition when supplied.
 */
const ReportGenerator = ({ loading, definitions = [], reports, selectedReportCode, selectedReportId, onSelect, onGenerate, onReportGenerated, onError, onSchedule }) => {
  const options = definitions.length ? definitions : (reports ?? []).map((r) => ({
    code: r.code ?? r.report_code ?? r.id, name: r.name ?? r.title ?? r.code ?? r.report_code ?? 'Report', description: r.description ?? '',
  })).filter((d) => d.code);
  const [mode, setMode] = useState('type');
  const [reportType, setReportType] = useState('data_access');
  const [classification, setClassification] = useState('');
  const [format, setFormat] = useState('csv');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [rangeError, setRangeError] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const selected = selectedReportCode ?? selectedReportId ?? '';
  const today = new Date().toISOString().slice(0, 10);

  const validate = (codeOverride) => {
    if (!codeOverride && mode === 'type' && (!createdFrom || !createdTo)) return 'Start and end dates are required.';
    if (createdFrom && createdTo && createdTo <= createdFrom) return 'End date must be after the start date.';
    if (createdTo && createdTo > today) return 'Dates cannot be in the future.';
    if (createdFrom && createdFrom > today) return 'Dates cannot be in the future.';
    return null;
  };
  const handleGenerate = async (codeOverride) => {
    const err = validate(codeOverride);
    if (err) { setRangeError(err); onError?.(err); return; }
    setRangeError(null);
    try {
      let result;
      if (!codeOverride && mode === 'type') {
        result = await onGenerate?.({ reportType, startDate: createdFrom, endDate: createdTo, classification: classification || undefined, format });
      } else {
        const filters = {};
        if (createdFrom) filters.created_from = createdFrom;
        if (createdTo) filters.created_to = createdTo;
        result = await onGenerate?.(codeOverride ?? selected, filters);
      }
      const jobId = result?.id ?? result?.jobId ?? null;
      setSubmitted({ jobId, at: new Date() });
      onReportGenerated?.(jobId, result);
    } catch (e) {
      const message = complianceErrorMessage(e, 'Report generation failed.');
      setRangeError(message);
      onError?.(message);
    }
  };
  const input = 'mt-1 block min-h-[44px] max-w-full rounded border px-3 py-2 text-sm';
  return (
    <div className="rounded-lg bg-white p-4 shadow">
      <div className="text-sm font-semibold text-gray-900">Generate a report</div>
      <p className="mt-1 text-sm text-gray-500">Generation runs asynchronously; download it from the generations list once ready.</p>
      {options.length > 0 && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Report templates">
          {options.map((d) => (
            <article key={d.code} className={`rounded-lg border p-3 ${selected === d.code && mode === 'definition' ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
              <h4 className="text-sm font-semibold text-gray-900">{d.name}</h4>
              <p className="mt-1 text-xs text-gray-500">{d.description}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" disabled={loading}
                  onClick={() => { setMode('definition'); onSelect?.(d.code); void handleGenerate(d.code); }}
                  className="min-h-[44px] rounded bg-gray-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 sm:min-h-0">
                  Generate
                </button>
                {onSchedule && (
                  <button type="button" disabled={loading}
                    onClick={() => onSchedule(d.code)}
                    className="min-h-[44px] rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50 sm:min-h-0">
                    Schedule
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      <fieldset className="mt-3">
        <legend className="text-sm font-medium text-gray-700">Report type</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {REPORT_TYPES.map(([value, labelText]) => (
            <label key={value} className={`flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-sm ${mode === 'type' && reportType === value ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
              <input type="radio" name="report-type" value={value} checked={mode === 'type' && reportType === value}
                onChange={() => { setMode('type'); setReportType(value); }} className="h-4 w-4 accent-indigo-600" />
              {labelText}
            </label>))}
          {options.length > 0 && (
            <label className={`flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-sm ${mode === 'definition' ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
              <input type="radio" name="report-type" value="definition" checked={mode === 'definition'}
                onChange={() => setMode('definition')} className="h-4 w-4 accent-indigo-600" />
              Saved definition
            </label>)}
        </div>
      </fieldset>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {mode === 'definition' && (
          <label className="text-xs text-gray-500">Report
            <select aria-label="Report" className={input} value={selected} onChange={(e) => onSelect?.(e.target.value)} disabled={loading}>
              {options.length === 0 && <option value="">No reports available</option>}
              {options.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
            </select></label>)}
        <label className="text-xs text-gray-500">From{mode === 'type' ? ' *' : ''}
          <input aria-label="Created from" type="date" max={today} className={input} value={createdFrom}
            onChange={(e) => setCreatedFrom(e.target.value)} disabled={loading} /></label>
        <label className="text-xs text-gray-500">To{mode === 'type' ? ' *' : ''}
          <input aria-label="Created to" type="date" max={today} className={input} value={createdTo}
            onChange={(e) => setCreatedTo(e.target.value)} disabled={loading} /></label>
        {mode === 'type' && (
          <label className="text-xs text-gray-500">Classification (optional)
            <select aria-label="Classification" className={input} value={classification}
              onChange={(e) => setClassification(e.target.value)} disabled={loading}>
              <option value="">All classifications</option>
              {['public', 'internal', 'confidential', 'restricted'].map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>)}
        <label className="text-xs text-gray-500">Format
          <select aria-label="Format" className={input} value={format} onChange={(e) => setFormat(e.target.value)} disabled={loading}>
            <option value="csv">CSV</option>
            <option value="pdf" disabled>PDF (not generated by server)</option>
            <option value="json" disabled>JSON (not generated by server)</option>
          </select></label>
        <button type="button" onClick={() => handleGenerate()}
          disabled={loading || (mode === 'definition' && (!selected || !options.length))}
          className="min-h-[44px] rounded bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-50">
          {loading ? 'Generating…' : 'Generate Report'}</button>
      </div>
      {rangeError && <p role="alert" className="mt-2 text-sm text-red-600">{rangeError}</p>}
      {(loading || submitted) && (
        <div className="mt-3" role="status" aria-live="polite">
          <span role="progressbar" aria-label="Report generation progress" className="block h-1.5 w-full overflow-hidden rounded bg-slate-200">
            <span className={`block h-full bg-indigo-500 ${loading ? 'w-1/2 animate-pulse' : 'w-full'}`} /></span>
          <p className="mt-1 text-xs text-gray-500">
            {loading ? 'Generating… ETA unavailable until the server reports progress.'
              : `Queued${submitted.jobId ? ` (job ${submitted.jobId})` : ''} — ETA unavailable; the generations list updates automatically.`}
          </p>
        </div>)}
    </div>);
};
export { ReportGenerator };
export default ReportGenerator;
