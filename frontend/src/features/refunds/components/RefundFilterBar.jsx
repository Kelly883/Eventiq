import React from 'react';
import { REFUND_REASON_LABELS } from './RefundReasonSelect';
export const EMPTY_REFUND_FILTERS = { status: '', eventId: '', search: '', reason: '', dateFrom: '', dateTo: '', amountMin: '', amountMax: '' };
const input = 'min-h-[44px] w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';
const RefundFilterBar = ({ filters, setFilters, errors = {} }) => {
  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });
  const field = (id, label, node, err) => (
    <div className="min-w-0"><label className="mb-1 block text-sm font-medium text-slate-700" htmlFor={id}>{label}</label>{node}
      {err && <p className="mt-1 text-xs text-red-600" role="alert">{err}</p>}</div>);
  return (
  <div className="sticky top-0 z-10 mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
    <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 md:grid-cols-4">
      {field('refund-status-filter', 'Status', (
        <select id="refund-status-filter" value={filters.status ?? ''} onChange={set('status')} className={input}>
          <option value="">All Statuses</option>
          {['pending','approved','rejected','processing','completed','failed'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>), errors.status)}
      {field('refund-event-filter', 'Event ID', (
        <input id="refund-event-filter" type="number" min="1" value={filters.eventId ?? ''} onChange={set('eventId')}
          placeholder="Any event" aria-invalid={Boolean(errors.eventId)} className={input} />), errors.eventId)}
      {field('refund-reason-filter', 'Reason', (
        <select id="refund-reason-filter" value={filters.reason ?? ''} onChange={set('reason')} className={input}>
          <option value="">All Reasons</option>
          {Object.entries(REFUND_REASON_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>), errors.reason)}
      {field('refund-search-filter', 'Search reference / user', (
        <input id="refund-search-filter" type="search" maxLength={100} value={filters.search ?? ''} onChange={set('search')}
          placeholder="Ticket ID, email or event" aria-invalid={Boolean(errors.search)} className={input} />), errors.search)}
      {field('refund-date-from', 'Submitted from', (
        <input id="refund-date-from" type="date" value={filters.dateFrom ?? ''} onChange={set('dateFrom')} aria-invalid={Boolean(errors.dateFrom)} className={input} />), errors.dateFrom)}
      {field('refund-date-to', 'Submitted to', (
        <input id="refund-date-to" type="date" value={filters.dateTo ?? ''} onChange={set('dateTo')} aria-invalid={Boolean(errors.dateTo)} className={input} />), errors.dateTo)}
      {field('refund-amount-min', 'Min amount', (
        <input id="refund-amount-min" type="number" min="0" step="0.01" value={filters.amountMin ?? ''} onChange={set('amountMin')} aria-invalid={Boolean(errors.amountMin)} className={input} />), errors.amountMin)}
      {field('refund-amount-max', 'Max amount', (
        <input id="refund-amount-max" type="number" min="0" step="0.01" value={filters.amountMax ?? ''} onChange={set('amountMax')} aria-invalid={Boolean(errors.amountMax)} className={input} />), errors.amountMax)}
    </div>
    <button type="button" onClick={() => setFilters({ ...EMPTY_REFUND_FILTERS })}
      className="mt-3 min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50">Clear Filters</button>
  </div>);
};
export default RefundFilterBar;
