// Money/status formatting for admin payments. Amounts arrive as
// decimal strings; formatting and summing stay in string/BigInt
// space so no float ever touches a money figure.

/** "1500.5" + "NGN" -> "NGN 1,500.50". Non-numeric passes through. */
export const formatMoney = (amount, currency) => {
  if (amount === null || amount === undefined || amount === '') return '—';
  const text = String(amount).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return currency ? `${currency} ${text}` : text;
  const [, sign, intPart, fracPart = ''] = match;
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (fracPart + '00').slice(0, 2);
  const value = `${sign}${grouped}.${frac}`;
  return currency ? `${currency} ${value}` : value;
};

/** Sum decimal strings exactly via BigInt cents; returns "1234.50". */
export const sumMoney = (amounts) => {
  let cents = 0n;
  for (const amount of amounts ?? []) {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(amount ?? '0').trim());
    if (!match) continue;
    const [, sign, intPart, fracPart = ''] = match;
    const value = BigInt(intPart) * 100n + BigInt((fracPart + '00').slice(0, 2));
    cents += sign === '-' ? -value : value;
  }
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

const STATUS_LABELS = {
  initiated: 'Initiated',
  pending: 'Pending',
  processing: 'Processing',
  success: 'Success',
  failed: 'Failed',
  refunded: 'Refunded',
  partially_refunded: 'Partially refunded',
  expired: 'Expired',
  reversed: 'Reversed',
  abandoned: 'Abandoned',
  charged_back: 'Charged back',
  refund_pending: 'Refund pending',
  refund_failed: 'Refund failed',
  cancelled: 'Cancelled',
};

export const humanStatus = (status) =>
  STATUS_LABELS[status] ?? (status ? String(status).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');

/** All 14 PaymentStatus enum values, for the status filter. */
export const PAYMENT_STATUSES = Object.keys(STATUS_LABELS);

/** States where money was collected (matches backend SUCCESS_STATES). */
export const SUCCESS_STATES = ['success', 'refunded', 'partially_refunded'];
