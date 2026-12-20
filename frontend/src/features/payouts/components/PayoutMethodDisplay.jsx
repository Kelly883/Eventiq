import React from 'react';
const LABELS = {
  ach: 'ACH', wire: 'Wire Transfer', wire_transfer: 'Wire Transfer',
  bank_transfer: 'Bank Transfer', bank: 'Bank Transfer',
  paystack: 'Paystack', flutterwave: 'Flutterwave',
};
/** Masked payout method, e.g. "Bank Transfer - ****1234". Only last 4 ever shown. */
const PayoutMethodDisplay = ({ payoutMethod, method, accountLastFour, bankLast4, bankName }) => {
  const raw = payoutMethod ?? method;
  const label = LABELS[String(raw ?? '').toLowerCase()] ?? (raw ? String(raw).replace(/_/g, ' ') : '—');
  const last4raw = accountLastFour ?? bankLast4;
  const digits = last4raw != null ? String(last4raw).replace(/\D/g, '') : '';
  const last4 = digits ? digits.slice(-4) : (last4raw ? String(last4raw).slice(-4) : null);
  return <span>{bankName ? `${bankName} · ` : ''}{label}{last4 ? ` - ****${last4}` : ''}</span>;
};
export default PayoutMethodDisplay;
