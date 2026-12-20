import React from 'react';
export const REFUND_METHOD_LABELS = {
  original_payment_method: 'Original Card',
  store_credit: 'Store Credit',
  alternative_payment_method: 'Alternative Card',
};
export const REFUND_METHOD_DESCRIPTIONS = {
  original_payment_method: 'Refund to your original payment method',
  store_credit: 'Credit to your Eventiq account',
  alternative_payment_method: 'Refund to a different card or account',
};
const RefundMethodBadge = ({ method, label }) => (
  <span data-method={method ?? 'unknown'} className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
    {label || REFUND_METHOD_LABELS[method] || (method ? String(method).replace(/_/g, ' ') : 'Unknown method')}
  </span>
);
export default RefundMethodBadge;
