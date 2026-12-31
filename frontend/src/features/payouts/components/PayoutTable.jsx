import React, { useEffect, useMemo, useState } from 'react';
import StatusBadge from './StatusBadge';
import PayoutBreakdown from './PayoutBreakdown';
import PayoutMethodDisplay from './PayoutMethodDisplay';
import { coolingOffMessage, formatCurrency, isCoolingOff } from '../utils';

const DEFAULT_COLUMNS = [
  { key: 'id', label: 'ID', value: (p) => p.id },
  { key: 'organizer', label: 'Organizer', value: (p) => p.organizer_name ?? p.organizer_id ?? '' },
  { key: 'event', label: 'Event', value: (p) => p.event_id ?? '' },
  { key: 'amount', label: 'Amount', value: (p) => Number(p.amount ?? p.payoutAmount) || 0 },
  { key: 'status', label: 'Status', value: (p) => p.status ?? '' },
  { key: 'date', label: 'Date', value: (p) => p.created_at ?? p.createdAt ?? '' },
];
/**
 * Sortable + expandable payout table; card layout on mobile.
 * Props: payouts, columns?, isLoading|loading, onSort, onRowExpand,
 * onRowClick, onAction (admin, status-gated, maker-checker + cooling-off).
 */
const PayoutTable = ({ payouts = [], columns, loading, isLoading, onSort, onRowExpand, onRowClick, onAction, actingId, currentUserId, selectedIds = null, onToggleSelect = null, initialExpandedId = null, allowedActions = null, hideEmptyState = false }) => {
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined'
    && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [expanded, setExpanded] = useState(initialExpandedId);
  // PRD 265 deep link: expand the linked payout once its row loads.
  useEffect(() => {
    if (initialExpandedId != null
      && payouts.some((p) => String(p.id) === String(initialExpandedId))) {
      setExpanded(payouts.find((p) => String(p.id) === String(initialExpandedId)).id);
    }
  }, [initialExpandedId, payouts]);
  const cols = columns?.length ? columns : DEFAULT_COLUMNS;
  const rows = useMemo(() => {
    if (!sort.key) return payouts;
    const col = cols.find((c) => c.key === sort.key) ?? DEFAULT_COLUMNS.find((c) => c.key === sort.key);
    if (!col?.value) return payouts;
    return [...payouts].sort((a, b) => {
      const [x, y] = [col.value(a), col.value(b)];
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [payouts, sort, cols]);

  if (loading ?? isLoading) return (
    <div className="space-y-2 p-6" role="status" aria-label="Loading payouts">
      {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />)}
      <span className="sr-only">Loading payouts…</span>
    </div>);
  if (!payouts.length) return hideEmptyState ? null : <div className="p-6 text-sm text-gray-500">No payouts match these filters.</div>;

  const toggleSort = (key) => {
    const next = { key, dir: sort.key === key ? -sort.dir : 1 };
    setSort(next); onSort?.(next.key, next.dir === 1 ? 'asc' : 'desc');
  };
  const toggleExpand = (payout) => {
    const next = expanded === payout.id ? null : payout.id;
    setExpanded(next); onRowExpand?.(payout, next != null);
  };
  const cell = (payout, key) => {
    switch (key) {
      case 'id': return `#${payout.id}`;
      case 'organizer': return payout.organizer_name ?? (payout.organizer_id != null ? `#${payout.organizer_id}` : '—');
      case 'event': return payout.event_id != null ? `Event ${payout.event_id}` : '—';
      case 'amount': return formatCurrency(payout.amount ?? payout.payoutAmount, payout.currency);
      case 'bank': { const last4 = payout.bank_last4 ?? payout.bankAccountLast4; return last4 ? `${payout.bank_name ?? payout.bankName ? `${payout.bank_name ?? payout.bankName} ` : ''}••${String(last4).slice(-4)}` : '—'; }
      case 'status': return <StatusBadge status={payout.status} />;
      case 'date': return (payout.created_at ?? payout.createdAt) ? new Date(payout.created_at ?? payout.createdAt).toLocaleDateString() : '—';
      default: { const col = cols.find((c) => c.key === key); return col?.render ? col.render(payout) : String(col?.value?.(payout) ?? '—'); }
    }
  };
  const actions = (payout) => {
    if (!onAction) return null;
    const cooling = coolingOffMessage(payout);
    const coolingOff = isCoolingOff(payout);
    const own = currentUserId != null && payout.initiated_by != null && String(payout.initiated_by) === String(currentUserId);
    const retryBlocked = payout.can_retry === false || Boolean(cooling);
    const btn = (action, label, cls, disabled = false, title) => (
      <button key={action} type="button" disabled={disabled || actingId === payout.id} title={title}
        onClick={(e) => { e.stopPropagation(); onAction(action, payout); }}
        className={`min-h-[44px] rounded px-2 py-1 text-xs font-medium disabled:opacity-50 ${cls}`}>
        {actingId === payout.id ? 'Working…' : label}</button>);
    const allowed = (action) => !allowedActions || allowedActions.includes(action);
    return (
      <div className="flex flex-wrap gap-1">
        {allowed('approve') && ['calculated', 'pending'].includes(payout.status) && (<>
          {btn('approve', 'Approve', 'bg-green-600 text-white hover:bg-green-700', own || coolingOff,
            own ? 'Maker-checker: you cannot approve your own payout' : coolingOff ? cooling : undefined)}
          {btn('reject', 'Reject', 'bg-red-600 text-white hover:bg-red-700')}
          {btn('cancel', 'Cancel', 'bg-gray-100 text-gray-700 hover:bg-gray-200')}</>)}
        {allowed('process') && payout.status === 'approved' && (<>
          {btn('process', 'Process', 'bg-indigo-600 text-white hover:bg-indigo-700', coolingOff, coolingOff ? cooling : undefined)}
          {btn('cancel', 'Cancel', 'bg-gray-100 text-gray-700 hover:bg-gray-200')}</>)}
        {allowed('retry') && payout.status === 'failed' && btn('retry', 'Retry', 'bg-indigo-600 text-white hover:bg-indigo-700',
          retryBlocked, retryBlocked ? (cooling || 'Retry limit reached') : undefined)}
        {own && ['calculated', 'pending'].includes(payout.status) && (
          <span className="w-full text-xs text-slate-500">You initiated this payout — another admin must approve it (maker-checker).</span>)}
      </div>);
  };
  const expandBtn = (payout) => (
    <button type="button" aria-expanded={expanded === payout.id}
      aria-label={`${expanded === payout.id ? 'Collapse' : 'Expand'} payout ${payout.id}`}
      onClick={(e) => { e.stopPropagation(); toggleExpand(payout); }}
      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700 shadow-sm hover:text-indigo-700 sm:min-h-[36px] sm:min-w-[36px]">
      {expanded === payout.id ? '−' : '+'}</button>);

  if (isMobile) return (
      <ul className="divide-y divide-slate-100" aria-label="Payouts">
        {rows.map((payout) => (
          <li key={payout.id} className="min-w-0 space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words font-bold text-slate-800">#{payout.id} · {cell(payout, 'amount')}</span>
              <StatusBadge status={payout.status} size="small" />
            </div>
            <p className="break-words text-sm text-slate-500">{cell(payout, 'organizer')} · {cell(payout, 'event')} · {cell(payout, 'date')}</p>
            {coolingOffMessage(payout) && <p className="text-xs text-amber-700">{coolingOffMessage(payout)}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {onToggleSelect && (
                <input type="checkbox" aria-label={`Select payout ${payout.id} for bulk action`}
                  disabled={!['calculated', 'pending'].includes(payout.status)}
                  checked={Boolean(selectedIds?.has(payout.id))}
                  onChange={() => onToggleSelect(payout)} className="h-4 w-4 accent-indigo-600" />)}
              {expandBtn(payout)}{actions(payout)}
            </div>
            {expanded === payout.id && <PayoutBreakdown payout={payout} />}
          </li>))}
      </ul>);
  return (
      <div className="max-w-full overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-slate-50"><tr>
            {onToggleSelect && <th className="px-4 py-3"><span className="sr-only">Select for bulk action</span></th>}
            <th className="px-4 py-3"><span className="sr-only">Expand</span></th>
            {cols.map((c) => (
              <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                <button type="button" onClick={() => toggleSort(c.key)} aria-label={`Sort by ${c.label}`} className="inline-flex min-h-[44px] items-center hover:text-gray-900">
                  {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>
              </th>))}
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Bank</th>
            {onAction && <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Actions</th>}
          </tr></thead>
          <tbody className="divide-y divide-gray-200 bg-white">
            {rows.map((payout) => (
              <React.Fragment key={payout.id}>
                <tr onClick={() => onRowClick?.(payout)} className="transition hover:bg-indigo-50/40">
                  {onToggleSelect && (
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select payout ${payout.id} for bulk action`}
                        disabled={!['calculated', 'pending'].includes(payout.status)}
                        checked={Boolean(selectedIds?.has(payout.id))}
                        onChange={() => onToggleSelect(payout)} className="h-4 w-4 accent-indigo-600" />
                    </td>)}
                  <td className="px-4 py-3">{expandBtn(payout)}</td>
                  {cols.map((c) => (
                    <td key={c.key} className="whitespace-nowrap px-4 py-3 text-sm text-gray-900">
                      {cell(payout, c.key)}
                      {c.key === 'status' && coolingOffMessage(payout) && (
                        <div className="mt-1 max-w-[220px] whitespace-normal text-xs text-amber-700">{coolingOffMessage(payout)}</div>)}
                    </td>))}
                  <td className="whitespace-nowrap px-4 py-3 text-sm text-gray-500">{cell(payout, 'bank')}</td>
                  {onAction && <td className="px-4 py-3 text-sm">{actions(payout)}</td>}
                </tr>
                {expanded === payout.id && (
                  <tr><td colSpan={cols.length + (onAction ? 3 : 2) + (onToggleSelect ? 1 : 0)} className="bg-slate-50 px-4 py-4">
                    <PayoutBreakdown payout={payout} /></td></tr>)}
              </React.Fragment>))}
          </tbody>
        </table>
      </div>);
};
export default PayoutTable;
