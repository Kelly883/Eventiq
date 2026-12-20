import React from 'react';

/** Low-stock alert. Either {count} (dashboard summary) or
 * {message, severity: 'low'|'critical'} for a specific tier/window. */
const LowStockAlert = ({ count, message, severity = 'low' }) => {
  const text = message ?? (count
    ? `${count} ticket ${count === 1 ? 'tier is' : 'tiers are'} low on stock. Consider increasing the allocated quantity.`
    : null);
  if (!text) return null;
  const critical = severity === 'critical';
  return (
    <div role="alert" className={`mb-6 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${
      critical ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
      <span aria-hidden="true">{critical ? '⛔' : '⚠'}</span>
      <span>{text}</span>
    </div>
  );
};

export default LowStockAlert;
