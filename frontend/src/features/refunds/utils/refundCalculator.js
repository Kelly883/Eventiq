/** Mirrors backend RefundService percentage selection. Estimate only;
 * server amount is authoritative. Money rounded to minor unit (2dp). */
export function calculateRefundAmount(ticketPrice, policy, { eventStarted = false } = {}) {
  const price = Number(ticketPrice);
  if (!Number.isFinite(price) || price < 0) return 0;
  let pct = policy?.refund_percentage_before_event ?? policy?.refundPercentageBeforeEvent ?? 100;
  if (eventStarted) {
    const after = policy?.refund_percentage_after_event_start ?? policy?.refundPercentageAfterEventStart;
    if (after != null) pct = after;
  }
  pct = Math.min(100, Math.max(0, Number(pct) || 0));
  return Math.round(price * pct) / 100;
}
export function refundBreakdown(ticketPrice, policy, opts) {
  const original = Math.max(0, Number(ticketPrice) || 0);
  const refund = calculateRefundAmount(original, policy, opts);
  return { original, refund, retained: Math.round((original - refund) * 100) / 100,
    percentage: original ? Math.round((refund / original) * 10000) / 100 : 0 };
}
