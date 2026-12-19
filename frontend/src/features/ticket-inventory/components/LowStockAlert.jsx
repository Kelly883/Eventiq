import React from 'react';

/** Shown when the summary reports tiers at/below their low-stock threshold. */
const LowStockAlert = ({ count }) => {
  if (!count) return null;
  return (
    <div role="alert" className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      {count} ticket {count === 1 ? 'tier is' : 'tiers are'} low on stock. Consider increasing the allocated quantity.
    </div>
  );
};

export default LowStockAlert;
