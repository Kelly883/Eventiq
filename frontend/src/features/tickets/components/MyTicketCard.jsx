import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import QRCodeDisplay from '../../checkout/components/QRCodeDisplay';
import { DeliveryStatusBadge } from '../../delivery/components/DeliveryStatusBadge';
import {
  addToWallet,
  downloadTicketPdf,
  downloadTicketIcs,
} from '../../checkout/services/ticketDeliveryService';
import { formatMoney } from '../../checkout/utils/checkoutFlow';
import { formatUserDate, parseEventInstant } from '../../../lib/userPreferences';

/**
 * Upgraded My Tickets card. Every action maps to an existing
 * capability: View Details / View Status routes, resend-delivery,
 * client-side PDF + ICS generation, wallet pass. There is no
 * transfer endpoint, so no transfer action is offered.
 */
const MyTicketCard = ({ ticket, featured = false, onResend, onViewDetails }) => {
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const validStart = parseEventInstant(ticket.eventStart, ticket.eventTimezone);
  const dateBadge = validStart
    ? validStart.toLocaleDateString(undefined, {
        day: 'numeric', month: 'short',
        ...(ticket.eventTimezone ? { timeZone: ticket.eventTimezone } : {}),
      })
    : null;
  // Same formatter as the dashboard lists so one event never shows
  // two different date/time strings across attendee pages.
  const dateLabel = validStart
    ? formatUserDate(validStart, { withTime: true, timeZone: ticket.eventTimezone })
    : 'Date not available';
  const statusLabel = ticket.fraudHeld
    ? 'Held for review'
    : ticket.checkedIn
      ? 'Checked in'
      : ticket.qrValue
        ? 'QR ready'
        : (ticket.status || 'Unknown');

  const cardTicket = {
    id: String(ticket.id),
    eventId: String(ticket.eventId ?? ''),
    eventTitle: ticket.eventTitle || 'Event',
    eventDate: ticket.eventStart || '',
    eventVenue: ticket.eventVenue || '',
    qrCodeData: ticket.qrValue || '',
    status: ticket.fraudHeld ? 'Held' : ticket.checkedIn ? 'Checked in' : ticket.status || 'unknown',
    fraudHeld: ticket.fraudHeld,
    code: ticket.code,
    deliveryStatus: ticket.deliveryStatus,
  };
  const tier = {
    id: 0,
    name: ticket.tierName || 'Ticket',
    price: Number(ticket.tierPrice) || 0,
    currency: ticket.tierCurrency || 'NGN',
  };

  const run = async (key, fn, success) => {
    if (busy) return;
    setBusy(key); setError(''); setNotice('');
    try {
      const msg = await fn();
      if (success || msg) setNotice(msg || success);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const btn = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-50';
  const secondary = `${btn} border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50`;

  return (
    <article className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className={`relative w-full overflow-hidden bg-gradient-to-br from-indigo-600 via-violet-600 to-rose-500 ${featured ? 'h-44 sm:h-56' : 'h-32 sm:h-36'}`}>
        {ticket.eventImage ? (
          <img
            src={ticket.eventImage}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover"
            onError={(e) => { e.currentTarget.style.display = 'none'; }}
          />
        ) : null}
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-2 bg-gradient-to-t from-black/60 to-transparent p-3 pt-8">
          {dateBadge && (
            <span className="rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-slate-900 shadow">
              {dateBadge}
            </span>
          )}
          <span className="flex flex-wrap gap-1.5">
            <span className="rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-indigo-800">
              {tier.name}
            </span>
            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${ticket.fraudHeld ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
              {statusLabel}
            </span>
          </span>
        </div>
      </div>

      <div className="min-w-0 p-4 sm:p-5">
        <h3 className="break-words text-lg font-bold text-slate-900">{cardTicket.eventTitle}</h3>
        <p className="mt-1 text-sm text-slate-500">{dateLabel}</p>
        <p className="break-words text-sm text-slate-500">{ticket.eventVenue || 'Venue not available'}</p>
        {ticket.code && <p className="mt-1 break-all text-sm text-slate-500">Code: {ticket.code}</p>}
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
          <span className="capitalize">Status: {ticket.fraudHeld ? 'Held for review' : ticket.status || 'unknown'}</span>
          {ticket.deliveryStatus && <DeliveryStatusBadge status={ticket.deliveryStatus} size="sm" label={`Delivery: ${String(ticket.deliveryStatus).replace(/_/g, ' ')}`} />}
          {tier.price > 0 && <span>{formatMoney(tier.price, tier.currency)}</span>}
        </p>
        {[ticket.attendeeName,
          ticket.fraudHeld ? 'Held for review — QR disabled' : null,
          !ticket.fraudHeld && ticket.refundEligible ? 'Refund available' : null,
          ticket.refundStatus ? `Refund: ${ticket.refundStatus}` : null,
        ].filter(Boolean).length > 0 && (
          <p className="mt-1 break-words text-xs text-slate-500">
            {[ticket.attendeeName,
              ticket.fraudHeld ? 'Held for review — QR disabled' : null,
              !ticket.fraudHeld && ticket.refundEligible ? 'Refund available' : null,
              ticket.refundStatus ? `Refund: ${ticket.refundStatus}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
        )}

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800" role="status">
            {notice}
          </div>
        )}

        <div className="mt-4 flex flex-col gap-4 border-t border-dashed border-slate-200 pt-4 sm:flex-row sm:items-start">
          <div className="shrink-0">
            {ticket.fraudHeld ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3" role="status">
                <p className="text-sm font-semibold text-amber-800">Ticket held for review</p>
                <p className="mt-1 text-xs text-amber-700">QR disabled while a payment review completes.</p>
              </div>
            ) : (
              <QRCodeDisplay
                data={cardTicket.qrCodeData}
                size={featured ? 150 : 120}
                label={`Ticket ${ticket.code || ticket.id} QR code`}
                lazy
              />
            )}
          </div>
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 min-[420px]:grid-cols-2">
            <button type="button" onClick={onViewDetails} className={`${btn} bg-indigo-600 text-white hover:bg-indigo-700`}>
              View Details
            </button>
            <Link to={`/my-tickets/${ticket.id}/status`} className={secondary}>
              View Status
            </Link>
            <button
              type="button"
              disabled={Boolean(busy) || ticket.fraudHeld}
              aria-busy={busy === 'pdf'}
              onClick={() => run('pdf', () => downloadTicketPdf({ ticket: cardTicket, ticketTier: tier, qrDataUrl: undefined }))}
              className={secondary}
            >
              {busy === 'pdf' ? 'Generating…' : 'Download PDF'}
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || ticket.fraudHeld}
              aria-busy={busy === 'resend'}
              onClick={() => run('resend', onResend)}
              className={secondary}
            >
              {busy === 'resend' ? 'Resending…' : 'Resend'}
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || ticket.fraudHeld}
              aria-busy={busy === 'wallet'}
              onClick={() => run('wallet', () => addToWallet({ ticketId: cardTicket.id }))}
              className={secondary}
            >
              {busy === 'wallet' ? 'Adding…' : 'Add to Wallet'}
            </button>
            <button
              type="button"
              disabled={Boolean(busy) || ticket.fraudHeld}
              onClick={() => downloadTicketIcs({ ticket: cardTicket, ticketTier: tier })}
              className={secondary}
            >
              Add to Calendar
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};

export default MyTicketCard;
