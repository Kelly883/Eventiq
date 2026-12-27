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

const METHOD_LABELS = {
  card: 'Card', bank_transfer: 'Bank transfer', transfer: 'Bank transfer',
  ussd: 'USSD', mobile_money: 'Mobile money', wallet: 'Wallet',
  saved_card: 'Saved card', qr: 'QR code', unknown: 'Unknown',
};
export const humanMethod = (method) =>
  METHOD_LABELS[method] ?? (method ? String(method).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');

const GATEWAY_LABELS = { paystack: 'Paystack', flutterwave: 'Flutterwave' };
export const humanGateway = (gateway) =>
  GATEWAY_LABELS[String(gateway ?? '').toLowerCase()] ??
  (gateway ? String(gateway).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');

/** Compact relative time ("5m ago"); absolute shown alongside in UI. */
export const relativeTime = (ts) => {
  if (!ts) return '';
  const then = new Date(ts).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
};
