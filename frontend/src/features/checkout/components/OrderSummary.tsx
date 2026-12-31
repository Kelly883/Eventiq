import React from 'react';
// Never invent a currency: format with the known one, plain otherwise.
import { formatCurrency } from '../../../lib/currencyUtils';
import { formatMoney } from '../utils/checkoutFlow';

interface OrderItem {
  readonly id: string;
  readonly ticketTierId: string;
  readonly quantity: number;
  readonly unitPrice: number;
  /** Server line total when known: lines then sum exactly to the
   *  server total instead of re-multiplying rounded unit prices. */
  readonly lineTotal?: number | null;
  readonly tierName?: string;
  readonly eventTitle?: string;
  readonly note?: string;
}

interface FeeBreakdownItem {
  readonly label: string;
  readonly amount: number;
}

interface OrderSummaryProps {
  items: OrderItem[];
  subtotal: number;
  fees: number;
  tax?: number;
  discount?: number;
  total: number;
  currency?: string | null;
  feeBreakdown?: FeeBreakdownItem[];
  locale?: string;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  footer?: React.ReactNode;
  compact?: boolean;
}

const OrderSummary: React.FC<OrderSummaryProps> = ({
  items,
  subtotal,
  fees,
  tax = 0,
  discount = 0,
  total,
  currency,
  feeBreakdown,
  locale = 'en-US',
  isLoading = false,
  error = null,
  onRetry,
  footer,
  compact = false,
}) => {
  const money = (amount: number) =>
    currency ? formatCurrency(amount, currency, locale) : formatMoney(amount, null);
  const formattedSubtotal = money(subtotal);
  const formattedTotal = money(total);

  const breakdown = (feeBreakdown?.length
    ? feeBreakdown
    : [
        fees !== 0 ? { label: 'Service fee', amount: fees } : null,
        tax > 0 ? { label: 'Tax', amount: tax } : null,
        discount > 0 ? { label: 'Discount', amount: -discount } : null,
      ].filter(Boolean) as FeeBreakdownItem[]).filter((f) => f.amount !== 0);

  if (isLoading) {
    return (
      <div
        className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm sm:p-6"
        aria-busy="true"
      >
        <h2 className="text-xl font-bold text-slate-900 mb-6">
          Order Summary
        </h2>
        <div className="space-y-3" role="status" aria-label="Loading order summary">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="flex justify-between items-baseline animate-pulse"
            >
              <span className="text-slate-600 text-sm bg-slate-100 rounded h-5 w-24" />
              <span className="text-slate-900 font-bold bg-slate-100 rounded h-5 w-24" />
            </div>
          ))}
        </div>
        <div className="mt-6 pt-6 border-t border-slate-200">
          <span className="text-slate-600 text-sm">Total</span>
          <span
            className="text-2xl font-bold text-slate-900 bg-slate-100 rounded h-10 w-32"
          />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="bg-white rounded-xl border border-red-200 p-4 shadow-sm sm:p-6"
        role="alert"
        aria-live="polite"
      >
        <h2 className="text-xl font-bold text-slate-900 mb-6">
          Order Summary
        </h2>
        <p className="text-sm text-red-700 mb-4">{error}</p>
        {onRetry && (
          <button type="button" onClick={onRetry}
            className="inline-flex min-h-[44px] items-center text-sm text-indigo-600 hover:underline font-medium"
            aria-label="Retry order summary">
            Retry
          </button>
        )}
      </div>
    );
  }

  if (compact) {
    const ticketCount = items.reduce((s, i) => s + i.quantity, 0);
    return (
      <details className="group rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-900">Order Summary</span>
            <span className="block truncate text-xs text-slate-600">
              {ticketCount} ticket{ticketCount === 1 ? '' : 's'}
              {items[0]?.eventTitle ? ` · ${items[0].eventTitle}` : ''} — tap to view
            </span>
          </span>
          <span className="min-w-0 break-words text-right text-lg font-bold tabular-nums text-indigo-700">{formattedTotal}</span>
        </summary>
        <div className="mt-3 space-y-2 border-t border-indigo-100 pt-3 text-sm">
          {items.map((item) => (
            <div key={item.id} className="flex justify-between gap-3">
              <span className="min-w-0 break-words text-slate-700">{item.quantity}x {item.tierName || item.ticketTierId}</span>
              <span className="min-w-0 break-words text-right tabular-nums text-slate-900">{money(item.lineTotal ?? item.quantity * item.unitPrice)}</span>
            </div>
          ))}
          {breakdown.map((fee) => (
            <div key={fee.label} className="flex justify-between gap-3 text-slate-600">
              <span className="min-w-0 break-words">{fee.label}</span><span className="min-w-0 break-words text-right tabular-nums">{money(fee.amount)}</span>
            </div>
          ))}
          <div className="flex justify-between gap-3 border-t border-indigo-100 pt-2 font-semibold text-slate-900">
            <span>Total</span><span className="min-w-0 break-words text-right tabular-nums">{formattedTotal}</span>
          </div>
          {footer}
        </div>
      </details>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 className="mb-4 text-lg font-bold text-slate-900">
        Order Summary
      </h2>

      {items.length > 0 ? (
        <div className="space-y-4 mb-6">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex justify-between gap-3 items-baseline group"
            >
              <div className="flex-1 min-w-0">
                <span className="block break-words text-slate-700">
                  {item.quantity}x {item.tierName || item.ticketTierId}{item.eventTitle && item.eventTitle !== item.tierName ? ` — ${item.eventTitle}` : ''}
                </span>
                <span className="block text-xs text-slate-500 truncate">
                  {item.unitPrice > 0
                    ? money(item.unitPrice) + ' each'
                    : ''}
                  {item.note ? <span className="block text-red-600">{item.note}</span> : null}
                </span>
              </div>
              <span className="min-w-0 break-words text-right text-slate-900 font-medium tabular-nums">
                {money(item.lineTotal ?? item.quantity * item.unitPrice)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-slate-500 mb-6">No items</p>
      )}

      <div className="space-y-2 mb-6">
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-slate-600">Subtotal</span>
          <span className="min-w-0 break-words text-right text-slate-900 font-medium tabular-nums">
            {formattedSubtotal}
          </span>
        </div>
        {breakdown.map((fee) => (
          <div
            key={fee.label}
            className="flex justify-between gap-3 text-sm text-slate-600"
          >
            <span className="min-w-0 break-words">{fee.label}</span>
            <span className="min-w-0 break-words text-right tabular-nums">{money(fee.amount)}</span>
          </div>
        ))}
      </div>

      <div className="mt-6 pt-6 border-t border-slate-200">
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
          <span className="text-slate-600 text-sm">Total</span>
          <span className="min-w-0 break-words text-right text-2xl font-bold text-slate-900 tabular-nums">
            {formattedTotal}
          </span>
        </div>
        {footer}
      </div>
    </div>
  );
};

export default OrderSummary;