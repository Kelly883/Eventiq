import React from 'react';
export const REFUND_REASON_LABELS = {
  event_cancelled: 'Event was cancelled',
  personal_circumstances: 'Personal circumstances',
  duplicate_purchase: 'Duplicate purchase',
  payment_issue: 'Payment issue',
  policy_violation: 'Policy violation',
  other: 'Other',
};
export const ALL_REFUND_REASONS = Object.keys(REFUND_REASON_LABELS);
const RefundReasonSelect = ({ reasons, value, onChange, error, id = 'refund-reason', required = true }) => {
  const allowed = (Array.isArray(reasons) && reasons.length ? reasons : ALL_REFUND_REASONS)
    .filter((r) => REFUND_REASON_LABELS[r]);
  const options = allowed.length ? allowed : ALL_REFUND_REASONS;
  return (
    <div>
      <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor={id}>
        Refund Reason {required && <span className="text-red-500">*</span>}
      </label>
      <select id={id} value={value} required={required} aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-[44px] w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
        <option value="" disabled>Select a reason</option>
        {options.map((r) => <option key={r} value={r}>{REFUND_REASON_LABELS[r]}</option>)}
      </select>
      {error && <p id={`${id}-error`} className="mt-1 text-xs text-red-600" role="alert">{error}</p>}
    </div>);
};
export default RefundReasonSelect;
