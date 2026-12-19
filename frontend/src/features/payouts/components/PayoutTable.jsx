import React from 'react';
import StatusBadges from './StatusBadges';
import { coolingOffMessage, formatCurrency, isCoolingOff } from '../utils';

/**
 * Payout rows (mapped PayoutResource). Admin actions render only when
 * onAction is supplied, gated by status:
 *   calculated/pending -> Approve, Reject, Cancel
 *   approved           -> Process, Cancel
 *   failed             -> Retry (when can_retry is not false / backoff over)
 * Maker-checker: the admin who initiated a payout cannot approve it —
 * Approve is disabled with an explanation when initiated_by is the
 * current user. Cooling-off disables approve/process with messaging.
 * Bank account is only ever shown as last-4.
 */
const PayoutTable = ({ payouts = [], loading, onRowClick, onAction, actingId, currentUserId }) => {
  if (loading) {
    return <div className="p-6 text-sm text-gray-500">Loading payouts...</div>;
  }
  if (!payouts.length) {
    return <div className="p-6 text-sm text-gray-500">No payouts match these filters.</div>;
  }

  const actionButton = (payout, action, label, className, disabled = false, title) => (
    <button
      key={action}
      type="button"
      disabled={disabled || actingId === payout.id}
      title={title}
      onClick={(e) => { e.stopPropagation(); onAction(action, payout); }}
      className={`px-2 py-1 text-xs font-medium rounded disabled:opacity-50 ${className}`}
    >
      {actingId === payout.id ? 'Working…' : label}
    </button>
  );

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200">
        <thead className="bg-gray-50">
          <tr>
            {['ID', 'Organizer', 'Event', 'Amount', 'Bank', 'Status', 'Date', ...(onAction ? ['Actions'] : [])].map((h) => (
              <th key={h} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-200">
          {payouts.map((payout) => {
            const cooling = coolingOffMessage(payout);
            const coolingOff = isCoolingOff(payout);
            const ownPayout = currentUserId != null && payout.initiated_by != null
              && String(payout.initiated_by) === String(currentUserId);
            const retryBlocked = payout.can_retry === false || Boolean(cooling);
            return (
              <tr
                key={payout.id}
                onClick={() => onRowClick?.(payout)}
                className="hover:bg-gray-50"
              >
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">#{payout.id}</td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                  {payout.organizer_name ?? (payout.organizer_id != null ? `#${payout.organizer_id}` : '—')}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                  {payout.event_id != null ? `Event ${payout.event_id}` : '—'}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                  {formatCurrency(payout.amount, payout.currency)}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {payout.bank_last4 ? `${payout.bank_name ? `${payout.bank_name} ` : ''}••${payout.bank_last4}` : '—'}
                </td>
                <td className="px-6 py-4 text-sm text-gray-900">
                  <StatusBadges status={payout.status} />
                  {cooling && <div className="mt-1 max-w-[220px] text-xs text-amber-700">{cooling}</div>}
                  {ownPayout && ['calculated', 'pending'].includes(payout.status) && (
                    <div className="mt-1 max-w-[220px] text-xs text-slate-500">
                      You initiated this payout — another admin must approve it (maker-checker).
                    </div>
                  )}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {payout.created_at ? new Date(payout.created_at).toLocaleDateString() : '—'}
                </td>
                {onAction && (
                  <td className="px-6 py-4 whitespace-nowrap text-sm">
                    <div className="flex flex-wrap gap-1">
                      {['calculated', 'pending'].includes(payout.status) && (
                        <>
                          {actionButton(payout, 'approve', 'Approve', 'bg-green-600 text-white hover:bg-green-700',
                            ownPayout || coolingOff,
                            ownPayout ? 'Maker-checker: you cannot approve your own payout'
                              : coolingOff ? cooling : undefined)}
                          {actionButton(payout, 'reject', 'Reject', 'bg-red-600 text-white hover:bg-red-700')}
                          {actionButton(payout, 'cancel', 'Cancel', 'bg-gray-100 text-gray-700 hover:bg-gray-200')}
                        </>
                      )}
                      {payout.status === 'approved' && (
                        <>
                          {actionButton(payout, 'process', 'Process', 'bg-indigo-600 text-white hover:bg-indigo-700',
                            coolingOff, coolingOff ? cooling : undefined)}
                          {actionButton(payout, 'cancel', 'Cancel', 'bg-gray-100 text-gray-700 hover:bg-gray-200')}
                        </>
                      )}
                      {payout.status === 'failed' && actionButton(
                        payout, 'retry', 'Retry', 'bg-indigo-600 text-white hover:bg-indigo-700',
                        retryBlocked, retryBlocked ? (cooling || 'Retry limit reached') : undefined,
                      )}
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default PayoutTable;
