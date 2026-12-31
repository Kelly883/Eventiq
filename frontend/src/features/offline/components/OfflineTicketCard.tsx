import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { OfflineEvent, OfflineTicket, OfflineTier } from '../types';
import { relativeTime } from './relativeTime';
import { formatUserDate } from '../../../lib/userPreferences';

export interface OfflineTicketCardProps {
  ticket: OfflineTicket & { eventName?: string; tierName?: string; qrCode?: string };
  event?: OfflineEvent | null;
  tier?: OfflineTier | null;
  lastSyncedAt?: string | null;
  onRefresh?: () => void;
}
/**
 * Cached ticket card: stacks vertically on mobile (smaller QR),
 * horizontal with QR right on desktop. Touch target ≥44px.
 */
export const OfflineTicketCard: React.FC<OfflineTicketCardProps> = ({ ticket, event, tier, lastSyncedAt, onRefresh }) => {
  const eventName = event?.name ?? ticket.eventName ?? 'Event';
  const tierName = tier?.name ?? ticket.tierName ?? null;
  const start = event?.startDate ?? null;
  const qr = ticket.qrCodeData ?? ticket.qrCode ?? ticket.ticket_code ?? null;
  const synced = relativeTime(lastSyncedAt ?? ticket.updatedAt);
  return (
    <article className="flex w-full min-w-0 flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:flex-row md:items-center" aria-label={`Offline ticket for ${eventName}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="truncate text-base font-semibold text-slate-900">{eventName}</h3>
          <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
            {synced ? `Synced ${synced}` : 'Cached'}
          </span>
          {ticket.status && <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium capitalize text-slate-700">{ticket.status}</span>}
        </div>
        <dl className="mt-2 space-y-1 text-sm text-slate-600">
          {tierName && <div className="flex gap-2"><dt className="font-medium text-slate-500">Tier</dt><dd className="min-w-0 break-all">{tierName}</dd></div>}
          <div className="flex gap-2"><dt className="font-medium text-slate-500">Order</dt><dd className="min-w-0 break-all">{ticket.orderNumber ?? ticket.orderId ?? '—'}</dd></div>
          {ticket.ticket_code && <div className="flex gap-2"><dt className="font-medium text-slate-500">Ticket code</dt><dd className="min-w-0 break-all">{ticket.ticket_code}</dd></div>}
          {start && <div className="flex gap-2"><dt className="font-medium text-slate-500">Starts</dt>
            <dd><time dateTime={start}>{formatUserDate(start, { withTime: true, timeZone: event?.timezone })}</time></dd></div>}
          {event?.venueName && <div className="flex gap-2"><dt className="font-medium text-slate-500">Venue</dt><dd className="min-w-0 break-all">{event.venueName}</dd></div>}
        </dl>
        {onRefresh && (
          <button type="button" onClick={onRefresh}
            className="mt-3 min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Refresh ticket
          </button>)}
      </div>
      <div className="flex shrink-0 justify-center md:justify-end">
        {qr ? (
          qr.startsWith('data:image') ? (
            <img src={qr} alt={`QR code for ${eventName}`} className="h-28 w-28 md:h-40 md:w-40" />
          ) : (
            <QRCodeSVG value={qr} size={160} className="h-28 w-28 md:h-40 md:w-40" aria-label={`QR code for ${eventName}`} role="img" />
          )
        ) : (
          <div className="flex h-28 w-28 items-center justify-center rounded-lg bg-slate-100 text-center text-xs text-slate-500 md:h-40 md:w-40">
            QR unavailable offline — sync to refresh
          </div>)}
      </div>
    </article>);
};
export default OfflineTicketCard;
