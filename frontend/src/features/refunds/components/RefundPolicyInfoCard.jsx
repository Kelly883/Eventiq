import React from 'react';
/** Accepts RefundPolicyResource (camelCase) or policy snapshot (snake_case). */
const RefundPolicyInfoCard = ({ policy }) => {
  if (!policy) return (
    <section aria-label="Refund policy" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
      <h3 className="font-semibold text-slate-900">Refund policy</h3>
      <p className="mt-1">Refunds are subject to the event organizer&apos;s refund policy. The final amount is confirmed when your request is reviewed.</p>
    </section>);
  const windowDays = policy.refundWindowDays ?? policy.refund_window_days;
  const before = policy.refundPercentageBeforeEvent ?? policy.refund_percentage_before_event;
  const after = policy.refundPercentageAfterEventStart ?? policy.refund_percentage_after_event_start;
  const allowAfter = policy.allowRefundsAfterEventStart ?? policy.allow_refunds_after_event_start;
  const processing = policy.processingTimeBusinessDays ?? policy.processing_time_business_days;
  const cancellation = policy.cancellationPolicy ?? policy.cancellation_policy ?? policy.description;
  const rows = [
    windowDays != null && ['Refund window', `${windowDays} day${Number(windowDays) === 1 ? '' : 's'}`],
    before != null && ['Before the event', `${Number(before)}% refund`],
    ['After the event starts', allowAfter ? (after != null ? `${Number(after)}% refund` : 'Refunds allowed') : 'No refunds'],
    processing != null && ['Processing time', `${processing} business day${Number(processing) === 1 ? '' : 's'}`],
  ].filter(Boolean);
  return (
    <section aria-label="Refund policy" className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="font-semibold text-slate-900">Refund policy</h3>
      <dl className="mt-3 space-y-2 text-sm">
        {rows.map(([k, v]) => (<div key={k} className="flex justify-between gap-4"><dt className="text-slate-500">{k}</dt><dd className="font-medium text-slate-900">{v}</dd></div>))}
      </dl>
      {cancellation && <p className="mt-3 text-sm text-slate-600">{cancellation}</p>}
    </section>);
};
export default RefundPolicyInfoCard;
