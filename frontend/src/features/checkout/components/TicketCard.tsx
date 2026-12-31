import React, { useCallback, useState } from 'react';
import { formatCurrency } from '../../../lib/currencyUtils';
import { formatUserDate } from '../../../lib/userPreferences';
import QRCodeDisplay from './QRCodeDisplay';
import { DeliveryStatusBadge } from '../../delivery/components/DeliveryStatusBadge';
import {
  addToWallet,
  downloadTicketPdf,
  downloadTicketIcs,
} from '../services/ticketDeliveryService';
import '../../tickets/my-tickets.css';

interface Ticket {
  readonly id: string;
  readonly orderId?: string;
  readonly eventId: string;
  readonly eventTitle: string;
  readonly eventDate: string;
  /** Event's own timezone, when the API sends one. */
  readonly eventTimezone?: string | null;
  readonly eventVenue: string;
  readonly qrCodeData: string;
  readonly status: string;
  /** Fraud-held tickets show the Held state with no usable QR. */
  readonly fraudHeld?: boolean;
  readonly code?: string | null;
  readonly deliveryStatus?: string | null;
}

interface TicketTier {
  readonly id: number;
  readonly name: string;
  readonly price: number;
  readonly currency: string;
  /** BCP 47 locale for price formatting; tiers carry currency, not locale. */
  readonly locale?: string;
}

interface TicketCardProps {
  ticket: Ticket;
  event?: { title: string; date: string; venue: string };
  ticketTier: TicketTier;
  /** Defer QR rendering until the card enters the viewport (multi-ticket perf). */
  lazyQr?: boolean;
  /** Real resend; resolve only on backend success, reject on failure. */
  onResend?: () => Promise<string | void>;
  onViewDetails?: () => void;
}

const TicketCard: React.FC<TicketCardProps> = ({
  ticket,
  event,
  ticketTier,
  lazyQr = true,
  onResend,
  onViewDetails,
}) => {
  const [pdfLoading, setPdfLoading] = useState(false);
  const [walletLoading, setWalletLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendLoading, setResendLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const dateStr = event?.date || ticket.eventDate;
  // Same formatter + event zone as the ticket list/detail, with the
  // time included: date-only in the viewer's zone could show a
  // different day than the list for the same ticket.
  const formattedDate = dateStr
    ? formatUserDate(dateStr, { withTime: true, timeZone: ticket.eventTimezone })
    : 'Date not available';
  const formattedVenue = event?.venue || ticket.eventVenue || 'Venue not available';

  const handleDownloadPdf = useCallback(async () => {
    setError(null);
    setPdfLoading(true);
    try {
      await downloadTicketPdf({
        ticket,
        event,
        ticketTier,
        qrDataUrl: undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate ticket PDF.';
      setError(message);
    } finally {
      setPdfLoading(false);
    }
  }, [ticket, event, ticketTier]);

  const handleAddToWallet = useCallback(async () => {
    setError(null);
    setWalletLoading(true);
    try {
      await addToWallet({ ticketId: ticket.id });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to add to wallet.';
      setError(message);
    } finally {
      setWalletLoading(false);
    }
  }, [ticket.id]);

  const handleDismissError = useCallback(() => setError(null), []);
  const handleResend = useCallback(async () => {
    if (!onResend) return;
    setError(null); setNotice(null); setResendLoading(true);
    try { const msg = await onResend(); setNotice(msg || 'Ticket resend queued.'); }
    catch (err) { setError(err instanceof Error ? err.message : 'Failed to resend ticket.'); }
    finally { setResendLoading(false); }
  }, [onResend]);

  return (
    <div className="tk">
      <div className="tk-main">
      {error && (
        <div
          className="mb-4 rounded bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700"
          role="alert"
          aria-live="polite"
        >
          {error}
          <button
            type="button"
            onClick={handleDismissError}
            className="ml-2 text-red-600 hover:underline"
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}

      {notice && <div className="mb-4 rounded bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800" role="status">{notice}</div>}
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <h3 className="mb-1 break-words text-lg font-bold text-slate-900">
            {event?.title || ticket.eventTitle}
          </h3>
          <p className="text-sm text-slate-500 mb-2">{formattedDate}</p>
          <p className="text-sm text-slate-500">{formattedVenue}</p>
          {ticket.code && <p className="break-all text-sm text-slate-500">Code: {ticket.code}</p>}
          {ticket.status && <p className="text-sm text-slate-500 capitalize">Status: {ticket.fraudHeld ? 'Held for review' : ticket.status}</p>}
          {ticketTier.price > 0 && (
            <p className="text-sm text-slate-500 mt-1">
              {formatCurrency(ticketTier.price, ticketTier.currency || 'NGN', ticketTier.locale || 'en-NG')}
            </p>
          )}
        </div>

        <div className="flex-shrink-0">
          <div className="flex flex-col items-start gap-2">
          <div className="ticket-tier-badge rounded bg-indigo-100 px-3 py-1 text-xs font-medium text-indigo-800">
            {ticketTier.name}
          </div>
          {ticket.deliveryStatus && <DeliveryStatusBadge status={ticket.deliveryStatus} size="sm" />}
          </div>
        </div>
      </div>

        <div className="tk-actions">
          {onViewDetails && (
            <button type="button" onClick={onViewDetails} className="tk-primary">View Details</button>
          )}
          {onResend && (
            <button type="button" onClick={handleResend} disabled={resendLoading || ticket.fraudHeld} aria-busy={resendLoading}>{resendLoading ? 'Resending…' : 'Resend'}</button>
          )}
          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={pdfLoading || ticket.fraudHeld}
            aria-busy={pdfLoading}
          >
            {pdfLoading ? 'Generating…' : 'Download PDF'}
          </button>
          <button
            type="button"
            onClick={handleAddToWallet}
            disabled={walletLoading || ticket.fraudHeld}
            aria-busy={walletLoading}
          >
            {walletLoading ? 'Adding…' : 'Add to Wallet'}
          </button>
          <button
            type="button"
            onClick={() => downloadTicketIcs({ ticket, event, ticketTier })}
            disabled={ticket.fraudHeld}
          >
            Add to Calendar
          </button>
        </div>
      </div>
      <div className="tk-stub">
        {ticket.fraudHeld ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3" role="status">
            <p className="text-sm font-semibold text-amber-800">Ticket held for review</p>
            <p className="text-xs text-amber-700 mt-1">
              QR disabled while a payment review completes.
            </p>
          </div>
        ) : (
          <QRCodeDisplay
            data={ticket.qrCodeData}
            size={150}
            label={`Ticket ${ticket.code || ticket.id} QR code`}
            lazy={lazyQr}
          />
        )}

      </div>
    </div>
  );
};

export default TicketCard;