import React, { useState } from 'react';
import { formatCurrency } from '../utils';
import StatusBadge from './StatusBadge';
import PayoutBreakdown from './PayoutBreakdown';
/** Self-contained expandable table row (keyboard-accessible toggle). */
const ExpandablePayoutRow = ({ payout, calculationDetails, expanded: controlled, onToggle }) => {
  const [internal, setInternal] = useState(false);
  const expanded = controlled ?? internal;
  const toggle = () => { if (controlled == null) setInternal(!expanded); onToggle?.(payout, !expanded); };
  return (
    <>
      <tr className="hover:bg-gray-50">
        <td className="px-4 py-3 text-sm text-gray-900">#{payout.id}</td>
        <td className="px-4 py-3 text-sm text-gray-900">{payout.event_id != null ? `Event ${payout.event_id}` : (payout.organizer_name ?? '—')}</td>
        <td className="px-4 py-3 text-sm text-gray-900">{formatCurrency(payout.amount ?? payout.payoutAmount, payout.currency)}</td>
        <td className="px-4 py-3 text-sm"><StatusBadge status={payout.status} /></td>
        <td className="px-4 py-3 text-sm text-gray-500">{payout.created_at ? new Date(payout.created_at).toLocaleDateString() : '—'}</td>
        <td className="px-4 py-3">
          <button type="button" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} payout ${payout.id}`}
            onClick={toggle} className="min-h-[44px] min-w-[44px] rounded bg-slate-100 px-2 text-xs sm:min-h-0 sm:min-w-0">{expanded ? '−' : '+'}</button>
        </td>
      </tr>
      {expanded && (
        <tr><td colSpan={6} className="bg-gray-50 px-4 py-4">
          <PayoutBreakdown payout={payout} calculationDetails={calculationDetails} />
        </td></tr>)}
    </>);
};
export default ExpandablePayoutRow;
