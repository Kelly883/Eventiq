// Formatting utilities for payouts

export const formatCurrency = (amount, currency = 'NGN') => {
  const value = Number(amount);
  const safe = Number.isFinite(value) ? value : 0;
  const code = String(currency || 'NGN').toUpperCase();
  try {
    return new Intl.NumberFormat('en-NG', { style: 'currency', currency: code }).format(safe);
  } catch {
    return `${code} ${safe.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
};

export const formatStatus = (status) => {
  const statusMap = {
    pending: 'Pending',
    calculated: 'Calculated',
    approved: 'Approved',
    processing: 'Processing',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
    rejected: 'Rejected',
  };
  return statusMap[status] || status || 'Unknown';
};

export const formatPayoutMethod = (method) => {
  const methodMap = {
    bank_transfer: 'Bank Transfer',
    paystack: 'Paystack',
    flutterwave: 'Flutterwave',
  };
  return methodMap[method] || method || '—';
};

/** Cooling-off / retry-backoff messaging; null when actionable now. */
export const coolingOffMessage = (payout, now = new Date()) => {
  const until = payout?.cooling_off_until ?? payout?.coolingOffUntil ?? null;
  if (until && new Date(until) > now) {
    return `Cooling-off until ${new Date(until).toLocaleString()} — approval/processing unlocks after that.`;
  }
  const retryAt = payout?.next_retry_at ?? payout?.nextRetryAt ?? null;
  if (payout?.status === 'failed' && retryAt && new Date(retryAt) > now) {
    return `Retry backoff until ${new Date(retryAt).toLocaleString()}.`;
  }
  return null;
};

export const isCoolingOff = (payout, now = new Date()) => Boolean(coolingOffMessage(payout, now))
  && Boolean(payout?.cooling_off_until ?? payout?.coolingOffUntil);
