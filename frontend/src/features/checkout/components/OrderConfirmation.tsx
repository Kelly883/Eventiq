import React from 'react';
import QRCodeDisplay from './QRCodeDisplay';
import OrderSummary from './OrderSummary';
import { formatCurrency } from '../../../lib/currencyUtils';
import { formatMoney, formatEventDate } from '../utils/checkoutFlow';

interface OrderConfirmationProps {
  orderId: string;
  total: number;
  currency?: string | null;
  eventTitle?: string | null;
  eventDate?: string | null;
  /** Event's own timezone: event time renders in this zone, matching
   *  the event page / dashboard / my tickets. */
  eventTimezone?: string | null;
  eventVenue?: string | null;
  /** Server price breakdown; absent means no tax/discount/fee lines
   *  are invented from the residual. */
  priceBreakdown?: { subtotal?: number | null; tax?: number; discount?: number } | null;
  createdAt?: string | null;
  /** Failed-payment retry destination (cart, where checkout restarts). */
  onTryAgain?: () => void;
  status: 'success' | 'failed' | 'pending';
  onContinueShopping: () => void;
  onViewTickets: () => void;
  items?: {
    id?: string | number;
    tierName?: string | null;
    eventTitle?: string | null;
    quantity: number;
    unitPrice?: number | null;
    lineTotal?: number | null;
  }[];
  tickets?: {
    id?: string | number | null;
    code?: string | null;
    tierName?: string | null;
    eventTitle?: string | null;
    status?: string | null;
    /** Canonical qr_code_data payload (null when unavailable/held). */
    qrValue?: string | null;
    fraudHeld?: boolean;
  }[];
  ticketCount?: number | null;
  /** Gateway that took the payment (Paystack/Flutterwave), when the API reports it. */
  paymentMethod?: string | null;
  /** Manual status re-check while pending (polling timeout path). */
  onCheckStatus?: () => void;
  checkingStatus?: boolean;
  pollTimedOut?: boolean;
  /** Medium-risk fraud review: payment done/pending, tickets held. */
  requiresAdditionalVerification?: boolean;
}

export default function OrderConfirmation({
  orderId,
  total,
  currency,
  eventTitle = null,
  eventDate = null,
  eventTimezone = null,
  priceBreakdown = null,
  eventVenue = null,
  createdAt = null,
  onTryAgain,
  status = 'success',
  onContinueShopping,
  onViewTickets,
  items,
  tickets,
  ticketCount,
  onCheckStatus,
  checkingStatus = false,
  pollTimedOut = false,
  paymentMethod = null,
  requiresAdditionalVerification = false,
}: OrderConfirmationProps) {
  const formattedTotal = currency ? formatCurrency(total, currency) : formatMoney(total, null);
  const succeeded = status === 'success';

  const eventWhen = formatEventDate(eventDate, eventTimezone) || eventDate;
  const orderedWhen = formatEventDate(createdAt) || createdAt;

  return (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm text-center sm:p-8 md:p-12">
          {succeeded ? (
            <>
              <div className="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-green-100 mb-6">
                <svg className="h-8 w-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h1 className="text-2xl font-bold text-slate-900 mb-2">Thank You</h1>
              <p className="text-slate-600 mb-6">
                Order placed — your payment was successful.
                {tickets?.some((t) => t.fraudHeld)
                  ? ' Some tickets are held for review; we will email you when the hold is lifted.'
                  : tickets && tickets.length > 0
                    ? ' Your tickets are below and in My Tickets. A copy may also arrive by email.'
                    : ' Your tickets will appear in My Tickets once issued. A copy may also arrive by email.'}
              </p>
            </>
          ) : status === 'failed' ? (
            <>
              <div className="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-red-100 mb-6">
                <svg className="h-8 w-8 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </div>
              <h1 className="text-2xl font-bold text-slate-900 mb-2">Payment failed</h1>
              <p className="text-slate-600 mb-6">
                We couldn't complete your payment. Your cart is kept — return to it to try again, or contact support.
              </p>
            </>
          ) : (
            <>
              <div className="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-amber-100 mb-6">
                <svg className="h-8 w-8 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <circle cx="12" cy="12" r="9" strokeWidth={2} /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 7v5l3 2" />
                </svg>
              </div>
              <h1 className="text-2xl font-bold text-slate-900 mb-2">Payment pending</h1>
              <p className="text-slate-600 mb-6">
                {pollTimedOut
                  ? 'Automatic checking timed out, but your payment may still complete. Check the status below — please do not pay again.'
                  : "We're confirming your payment with the provider. This page updates automatically — please do not pay again while it is pending."}
              </p>
            </>
          )}

          {(eventTitle || eventWhen || eventVenue || orderedWhen) && (
            <div className="mb-4 rounded-xl border border-slate-100 bg-slate-50 p-4 text-left text-sm">
              {eventTitle && <p className="font-semibold text-slate-900">{eventTitle}</p>}
              {(eventWhen || eventVenue) && (
                <p className="text-slate-600">{[eventWhen, eventVenue].filter(Boolean).join(' · ')}</p>
              )}
              {orderedWhen && <p className="text-slate-500">Ordered {orderedWhen}</p>}
            </div>
          )}

          {requiresAdditionalVerification && status !== 'failed' && (
            <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-left text-sm text-amber-900">
              <strong>Your order is under review.</strong> This transaction requires
              additional verification, so your tickets are held until it is approved.
              We&apos;ll email you when the review is complete — please do not pay again.
            </div>
          )}

          {items && items.length > 0 && (
            <div className="text-left mb-4">
              <OrderSummary
                items={items.map((item, idx) => ({
                  id: String(item.id ?? idx),
                  ticketTierId: String(item.id ?? idx),
                  quantity: item.quantity,
                  unitPrice: item.unitPrice ?? (item.lineTotal != null && item.quantity ? item.lineTotal / item.quantity : 0),
                  lineTotal: item.lineTotal ?? null,
                  tierName: item.tierName || 'Ticket',
                  eventTitle: item.eventTitle || undefined,
                }))}
                subtotal={priceBreakdown?.subtotal ?? items.reduce((s, i) => s + (i.lineTotal ?? (i.unitPrice ?? 0) * i.quantity), 0)}
                fees={0}
                tax={priceBreakdown?.tax ?? 0}
                discount={priceBreakdown?.discount ?? 0}
                total={total}
                currency={currency}
              />
            </div>
          )}

          {((tickets && tickets.length > 0) || (ticketCount != null && ticketCount > 0)) && (
            <div className="text-left bg-slate-50 rounded-xl border border-slate-100 p-4 mb-4">
              <h3 className="text-sm font-bold text-slate-900 mb-2">
                Tickets{ticketCount != null ? ` (${ticketCount})` : ''}
              </h3>
              {tickets && tickets.length > 0 ? (
                <ul className="space-y-3">
                  {tickets.map((ticket, idx) => (
                    <li key={ticket.id ?? idx} className="flex flex-wrap items-center justify-between gap-4 text-sm">
                      <span className="min-w-0 break-words text-slate-700">
                        {ticket.tierName || 'Ticket'}
                        {ticket.eventTitle ? ` — ${ticket.eventTitle}` : ''}
                        {ticket.code ? ` · ${ticket.code}` : ''}
                        {ticket.fraudHeld ? (
                          <span className="block text-amber-700 mt-1">
                            Held for review — QR disabled until the hold is lifted.
                          </span>
                        ) : ticket.status ? (
                          <span className="block text-slate-500 capitalize mt-1">{ticket.status}</span>
                        ) : null}
                      </span>
                      {!ticket.fraudHeld && ticket.qrValue && (
                        <QRCodeDisplay data={ticket.qrValue} size={72} label={`Ticket ${ticket.code || ticket.id} QR code`} />
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-600">
                  {succeeded ? 'Your tickets are ready in My Tickets.' : 'Tickets will appear here once payment is confirmed.'}
                </p>
              )}
            </div>
          )}

          <div className="bg-slate-50 rounded-xl border border-slate-100 p-4 mb-8">
            {!(items && items.length > 0) && (
              <div className="flex flex-wrap justify-between gap-x-3 mb-2">
                <span className="text-slate-600 text-sm">Order total</span>
                <span className="text-slate-900 font-semibold tabular-nums">{formattedTotal}</span>
              </div>
            )}
            {paymentMethod && (
              <div className="flex flex-wrap justify-between gap-x-3 mb-2">
                <span className="text-slate-600 text-sm">Payment method</span>
                <span className="text-slate-900 font-semibold text-sm capitalize">{paymentMethod}</span>
              </div>
            )}
            <div className="flex flex-wrap justify-between gap-x-3">
              <span className="text-slate-600 text-sm">Order reference</span>
              <span className="min-w-0 max-w-full truncate font-mono text-sm text-slate-900 sm:max-w-[180px]">{orderId}</span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            {succeeded && (
              <button
                type="button"
                onClick={onViewTickets}
                className="flex-1 min-h-[44px] px-5 py-3 rounded-xl font-semibold text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
              >
                View My Tickets
              </button>
            )}
            {status === 'pending' ? (
              onCheckStatus && (
                <button
                  type="button"
                  onClick={onCheckStatus}
                  disabled={checkingStatus}
                  className="flex-1 min-h-[44px] px-5 py-3 rounded-xl font-semibold text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors disabled:opacity-60"
                >
                  {checkingStatus ? 'Checking…' : 'Check payment status'}
                </button>
              )
            ) : succeeded ? (
              <button
                type="button"
                onClick={onContinueShopping}
                className="flex-1 min-h-[44px] px-5 py-3 rounded-xl font-semibold text-indigo-600 bg-white border border-indigo-600 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
              >
                Continue shopping
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTryAgain ?? onContinueShopping}
                  className="flex-1 min-h-[44px] px-5 py-3 rounded-xl font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
                >
                  Return to cart to try again
                </button>
                <a
                  href="/help"
                  className="inline-flex flex-1 min-h-[44px] items-center justify-center px-5 py-3 rounded-xl font-semibold text-indigo-600 bg-white border border-indigo-600 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
                >
                  Contact support
                </a>
              </>
            )}
          </div>
        </div>
  );
}
