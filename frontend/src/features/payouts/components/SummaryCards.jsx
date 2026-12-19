import React from 'react';
import { formatCurrency } from '../utils';

// Handles both summary shapes:
//  admin     {total_settled,total_pending,total_calculated,total_approved,
//             total_processing,total_failed,total_platform_fee}
//  organizer {total_earned,total_pending,total_processed,next_payout}
// Values are coerced in payoutService.mapSummary; formatCurrency is
// NaN-safe, so a missing field renders 0, never "NaN".
const SummaryCards = ({ summary, variant }) => {
  if (!summary) return null;
  const currency = summary.currency ?? 'NGN';
  const isAdmin = variant === 'admin'
    || summary.total_settled != null || summary.total_platform_fee != null;

  const cards = isAdmin
    ? [
      { label: 'Total Settled', value: summary.total_settled, color: 'bg-green-50' },
      { label: 'Calculated', value: summary.total_calculated, color: 'bg-indigo-50' },
      { label: 'Approved', value: summary.total_approved, color: 'bg-teal-50' },
      { label: 'Pending', value: summary.total_pending, color: 'bg-yellow-50' },
      { label: 'Processing', value: summary.total_processing, color: 'bg-blue-50' },
      { label: 'Failed', value: summary.total_failed, color: 'bg-red-50' },
      { label: 'Platform Fee', value: summary.total_platform_fee, color: 'bg-purple-50' },
    ]
    : [
      { label: 'Total Earned', value: summary.total_earned, color: 'bg-green-50' },
      { label: 'Pending', value: summary.total_pending, color: 'bg-yellow-50' },
      { label: 'Processed', value: summary.total_processed, color: 'bg-blue-50' },
      { label: 'Next Payout', value: summary.next_payout, color: 'bg-purple-50' },
    ];

  return (
    <div className={`grid grid-cols-1 gap-6 ${isAdmin ? 'md:grid-cols-4 xl:grid-cols-7' : 'md:grid-cols-4'}`}>
      {cards.map((card) => (
        <div key={card.label} className={`p-6 rounded-lg ${card.color}`}>
          <div className="text-sm font-medium text-gray-500">{card.label}</div>
          <div className="text-2xl font-bold text-gray-900">{formatCurrency(card.value, currency)}</div>
        </div>
      ))}
    </div>
  );
};

export default SummaryCards;
