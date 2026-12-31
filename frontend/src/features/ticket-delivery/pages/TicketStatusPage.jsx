import React, { useState, useEffect, useCallback, useRef } from 'react';
import { QRCodeDisplay } from '../../delivery/components/QRCodeDisplay';
import { DeliveryMethodCard } from '../../delivery/components/DeliveryMethodCard';
import { DeliveryTimeline } from '../../delivery/components/DeliveryTimeline';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { downloadTicketPdf } from '../../checkout/services/ticketDeliveryService';
import { api } from '../../../lib/api';
import { normalizeTicket, formatEventDate } from '../../checkout/utils/checkoutFlow';
import { resendErrorMessage, deliveryLoadErrorMessage } from '../utils/deliveryErrors';

const CHANNELS = [
  { key: 'email', label: 'Email Delivery', icon: '✉️', endpoint: 'resend-email', action: 'Resend Code', busy: 'Sending...' },
  { key: 'sms', label: 'SMS Gateway', icon: '📱', endpoint: 'resend-sms', action: 'Resend Code', busy: 'Sending...' },
  { key: 'dashboard', label: 'App Dashboard', icon: '🖥️', endpoint: 'resend-dashboard', action: 'Force Sync', busy: 'Syncing...' },
];

/** Delivery channel state exactly as reported by the backend, or null. */
const channelState = (raw, key) => {
  const status = raw?.deliveryStatus?.[key] ?? raw?.delivery_status?.[key] ?? null;
  if (!status || typeof status !== 'object') return null;
  return {
    sent: Boolean(status.sent ?? status.delivered),
    raw: status.status ?? null,
    recipient: status.recipient ?? status.to ?? null,
    timestamp: status.timestamp ?? status.sent_at ?? status.delivered_at ?? null,
  };
};

const TicketStatusPage = () => {
  const { ticketId } = useParams();
  const navigate = useNavigate();
  const [searchCode, setSearchCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [resendingChannel, setResendingChannel] = useState(null);
  const [toast, setToast] = useState(null);
  // Raw backend payload; display fields come from normalizeTicket so the
  // QR is qr_code_data only and fraud-held tickets expose no usable QR.
  const [rawTicket, setRawTicket] = useState(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [newRecipient, setNewRecipient] = useState('');
  const [recipientChannel, setRecipientChannel] = useState('email');
  const fetchSeqRef = useRef(0);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const fetchTicket = useCallback(async (code, { silent = false } = {}) => {
    const lookup = String(code || '').trim();
    if (!lookup) {
      showToast('Please enter a valid ticket code.', 'error');
      return false;
    }
    const seq = ++fetchSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const response = await api.get(`/tickets/${encodeURIComponent(lookup)}`);
      // A slower earlier lookup must not overwrite a newer one.
      if (seq !== fetchSeqRef.current) return false;
      const payload = response?.data?.data ?? response?.data ?? null;
      if (payload && (payload.id != null || payload.code || payload.ticket_id)) {
        setRawTicket(payload);
        if (!silent) showToast('Ticket details fetched successfully.');
        return true;
      }
      if (!silent) {
        setRawTicket(null);
        setError(`No ticket found for code "${lookup}". Please check the reference and try again.`);
      }
      return false;
    } catch (err) {
      if (seq !== fetchSeqRef.current) return false;
      if (err?.response?.status === 401) {
        navigate('/login');
        return false;
      }
      if (!silent) {
        setRawTicket(null);
        // Banner only — not duplicated as a toast (PRD 313).
        setError(deliveryLoadErrorMessage(err, 'ticket'));
      }
      return false;
    } finally {
      if (!silent && seq === fetchSeqRef.current) setLoading(false);
    }
  }, [showToast, navigate]);

  useEffect(() => {
    if (ticketId) {
      setSearchCode(ticketId);
      fetchTicket(ticketId);
    }
  }, [ticketId, fetchTicket]);

  const handleSearch = async (e) => {
    e.preventDefault();
    await fetchTicket(searchCode);
  };

  const ticket = rawTicket ? normalizeTicket(rawTicket) : null;
  // Resend targets the loaded ticket's own identity, never re-typed input.
  const ticketRef = ticket?.code ?? ticket?.id ?? null;

  const triggerRedelivery = async (channel) => {
    if (!ticketRef || resendingChannel) return;
    const { endpoint } = CHANNELS.find((c) => c.key === channel);
    setResendingChannel(channel);
    try {
      await api.post(`/tickets/${encodeURIComponent(ticketRef)}/${endpoint}`);
      // Success only on backend success; then refetch so the channel
      // state shown is the backend's, not a locally fabricated receipt.
      showToast(`Ticket resend initiated via ${channel.toUpperCase()}.`);
      await fetchTicket(ticketRef, { silent: true });
    } catch (err) {
      showToast(resendErrorMessage(err), 'error');
    } finally {
      setResendingChannel(null);
    }
  };

  const price = rawTicket?.price ?? rawTicket?.total_paid ?? rawTicket?.amount ?? null;
  const deliveryEvents = Array.isArray(rawTicket?.events) ? rawTicket.events : [];
  const failedEvent = deliveryEvents.find((e) => String(e.status).toLowerCase() === 'failed') || null;
  const anySent = CHANNELS.some((c) => channelState(rawTicket, c.key)?.sent);
  // 'Pending' only when the backend actually queued an attempt; a
  // valid ticket with no delivery attempt is not 'pending' delivery.
  const anyQueued = deliveryEvents.some((e) => ['pending', 'queued'].includes(String(e.status).toLowerCase()))
    || CHANNELS.some((c) => ['pending', 'queued'].includes(String(channelState(rawTicket, c.key)?.raw || '').toLowerCase()));
  const deliveryBadge = failedEvent && !anySent
    ? { label: 'Delivery failed', classes: 'bg-red-100 text-red-800 border-red-200' }
    : anySent
      ? { label: 'Delivered', classes: 'bg-green-100 text-green-800 border-green-200' }
      : anyQueued
        ? { label: 'Delivery pending', classes: 'bg-amber-100 text-amber-800 border-amber-200' }
        : { label: 'Delivery not sent yet', classes: 'bg-slate-100 text-slate-700 border-slate-200' };

  const handleDownloadPdf = async () => {
    if (!ticket || ticket.fraudHeld || pdfBusy) return;
    setPdfBusy(true);
    try {
      await downloadTicketPdf({
        ticket: {
          id: ticket.code ?? ticket.id,
          eventTitle: ticket.eventTitle || 'Event ticket',
          eventDate: ticket.eventStart || '',
          eventVenue: ticket.eventVenue || '',
          status: ticket.status || 'valid',
          orderId: rawTicket?.order_id ?? ticket.id,
        },
        event: null,
        ticketTier: { name: ticket.tierName || 'Ticket' },
        qrDataUrl: undefined,
      });
    } catch (err) {
      showToast('Failed to generate ticket PDF. Please try again.', 'error');
    } finally {
      setPdfBusy(false);
    }
  };

  // Change recipient: resend-delivery accepts an explicit recipient for
  // the chosen channel; the backend validates ownership + recipient.
  const handleResendToRecipient = async (e) => {
    e.preventDefault();
    if (!ticketRef || resendingChannel || !newRecipient.trim()) return;
    setResendingChannel(recipientChannel);
    try {
      await api.post(`/tickets/${encodeURIComponent(ticketRef)}/resend-delivery`, {
        channel: recipientChannel,
        recipient: newRecipient.trim(),
      });
      showToast(`Ticket resend initiated via ${recipientChannel.toUpperCase()} to ${newRecipient.trim()}.`);
      setNewRecipient('');
      await fetchTicket(ticketRef, { silent: true });
    } catch (err) {
      showToast(resendErrorMessage(err), 'error');
    } finally {
      setResendingChannel(null);
    }
  };

  return (
    <div className="py-10 px-4 sm:px-6 lg:px-8 font-sans" id="ticket-status-container">
      {toast && (
        <div
          id="status-toast"
          role="status"
          className={`fixed left-5 right-5 top-5 z-50 flex max-w-[calc(100vw-2.5rem)] items-center break-words p-4 rounded-lg shadow-lg border transition-all duration-300 sm:left-auto ${
            toast.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span className="font-medium mr-2">{toast.type === 'error' ? '✕' : '✓'}</span>
          <span>{toast.message}</span>
        </div>
      )}

      <div className="max-w-4xl mx-auto">
        <Link to="/my-tickets" className="mb-4 inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
          ← Back to my tickets
        </Link>
        <div className="text-center mb-10">
          <h1 className="text-4xl font-extrabold text-slate-900 tracking-tight mb-2" id="portal-title">
            Ticket Delivery &amp; Status Portal
          </h1>
          <p className="text-lg text-slate-600 max-w-xl mx-auto">
            Check delivery status and re-send your ticket by email, SMS, or to your dashboard.
          </p>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 mb-8" id="search-panel">
          <form onSubmit={handleSearch} className="sm:flex gap-4 items-center">
            <div className="relative flex-grow">
              <label htmlFor="ticket-code-input" className="sr-only">Ticket Code</label>
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <span className="text-slate-400 font-mono text-sm">#</span>
              </div>
              <input
                id="ticket-code-input"
                type="text"
                value={searchCode}
                onChange={(e) => setSearchCode(e.target.value)}
                placeholder="Enter Ticket Reference Code (e.g., EVQ-8490-NG)"
                className="block w-full pl-8 pr-3 py-3 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-500 focus:border-transparent font-mono text-slate-800 text-sm"
              />
            </div>
            <button
              id="search-button"
              type="submit"
              disabled={loading || !searchCode.trim()}
              className="mt-3 sm:mt-0 w-full sm:w-auto px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white font-medium rounded-xl transition duration-250 flex items-center justify-center shadow-sm disabled:opacity-50"
            >
              {loading ? 'Searching...' : 'Check Status'}
            </button>
          </form>
        </div>

        {error && !loading && (
          <div className="mb-6 p-4 bg-red-50 text-red-700 rounded-xl border border-red-200 text-sm" role="alert">
            <p>{error}</p>
            <div className="mt-3 flex gap-3">
              <button type="button" onClick={() => fetchTicket(searchCode)} disabled={loading || !searchCode.trim()}
                className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-white border border-red-300 font-medium hover:bg-red-100 disabled:opacity-50">
                Retry
              </button>
              <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 font-medium hover:bg-slate-50">
                Back to my tickets
              </Link>
            </div>
          </div>
        )}

        {loading && (
          <div className="space-y-4" aria-busy="true" aria-label="Loading ticket">
            <div className="h-64 rounded-2xl bg-slate-200 animate-pulse" />
            <div className="h-24 rounded-2xl bg-slate-100 animate-pulse" />
            <div className="h-24 rounded-2xl bg-slate-100 animate-pulse" />
          </div>
        )}

        {!ticket && !loading && !error && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 text-center sm:p-12" id="empty-state">
            <div className="text-4xl mb-4">🎟️</div>
            <h3 className="text-lg font-bold text-slate-900 mb-2">No ticket loaded</h3>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Enter a ticket reference code above to check its delivery status across email, SMS, and the app dashboard.
            </p>
          </div>
        )}

        {ticket && !loading && (
          <>
          <div className="mb-6 flex flex-wrap items-center gap-3">
            <span className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-semibold ${deliveryBadge.classes}`}>
              {deliveryBadge.label}
            </span>
            <button type="button" onClick={handleDownloadPdf} disabled={pdfBusy || ticket.fraudHeld}
              className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
              {pdfBusy ? 'Generating…' : 'Download PDF'}
            </button>
          </div>
          {failedEvent && (
            <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4" role="alert">
              <p className="font-semibold text-red-800">Delivery failed{failedEvent.channel ? ` via ${failedEvent.channel}` : ''}</p>
              {failedEvent.error_message && <p className="mt-1 text-sm text-red-700">{failedEvent.error_message}</p>}
              {/* Troubleshooting steps live in the single list below
                  (batch F: this alert duplicated them verbatim). */}
              <button type="button" disabled={resendingChannel !== null}
                onClick={() => triggerRedelivery(failedEvent.channel || 'email')}
                className="mt-3 inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50">
                {resendingChannel ? 'Resending…' : 'Resend Ticket'}
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-8">
            <div className="md:col-span-7 flex flex-col" id="ticket-visual-section">
              <div className="bg-gradient-to-br from-indigo-900 to-slate-900 rounded-3xl text-white shadow-xl overflow-hidden relative flex-grow flex flex-col justify-between">
                <div className="p-5 sm:p-8">
                  <div className="mb-6 flex flex-wrap justify-between gap-3 items-start">
                    <div>
                      <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border ${
                        ticket.fraudHeld
                          ? 'bg-amber-500 bg-opacity-20 text-amber-200 border-amber-400 border-opacity-40'
                          : 'bg-emerald-500 bg-opacity-20 text-emerald-300 border-emerald-500 border-opacity-30'
                      }`}>
                        ● {ticket.fraudHeld ? 'Held for review' : ticket.checkedIn ? 'Checked in' : ticket.status || 'Unknown'}
                      </span>
                      {ticket.tierName && (
                        <p className="mt-2 text-xs uppercase tracking-widest text-indigo-200 font-semibold">{ticket.tierName}</p>
                      )}
                    </div>
                    {ticket.code && (
                      <div className="min-w-0 text-right">
                        <span className="text-xs text-indigo-300 block font-mono">Reference Code</span>
                        <span className="mt-0.5 block break-all rounded bg-white bg-opacity-10 px-2 py-1 font-mono text-sm font-bold">{ticket.code}</span>
                      </div>
                    )}
                  </div>

                  <h3 className="mb-4 break-words text-2xl font-bold leading-tight tracking-tight">{ticket.eventTitle || 'Event ticket'}</h3>

                  <div className="space-y-3 text-sm text-indigo-100">
                    {ticket.attendeeName && (
                      <div className="flex items-center">
                        <span className="text-indigo-300 w-5 mr-1 font-semibold">👤</span>
                        <span className="min-w-0 break-words">{ticket.attendeeName}</span>
                      </div>
                    )}
                    {ticket.eventStart && (
                      <div className="flex items-center">
                        <span className="text-indigo-300 w-5 mr-1">📅</span>
                        <span>{formatEventDate(ticket.eventStart, ticket.eventTimezone) || ticket.eventStart}</span>
                      </div>
                    )}
                    {ticket.eventVenue && (
                      <div className="flex items-start">
                        <span className="text-indigo-300 w-5 mr-1 mt-0.5">📍</span>
                        <span className="min-w-0 flex-1 break-words">{ticket.eventVenue}</span>
                      </div>
                    )}
                    <div className="flex items-center">
                      <span className="text-indigo-300 w-5 mr-1">💺</span>
                      <span>
                        Seat: {[rawTicket?.section, rawTicket?.row, rawTicket?.seat_number ?? rawTicket?.seat]
                          .filter(Boolean).join(' · ') || 'No assigned seat (general admission)'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="relative flex items-center my-2">
                  <div className="absolute left-0 -ml-4 w-8 h-8 rounded-full bg-slate-50 border-r border-indigo-950 z-10"></div>
                  <div className="w-full border-t border-dashed border-indigo-200 border-opacity-30 mx-4"></div>
                  <div className="absolute right-0 -mr-4 w-8 h-8 rounded-full bg-slate-50 border-l border-indigo-950 z-10"></div>
                </div>

                <div className="flex flex-col items-center justify-between gap-6 bg-white bg-opacity-5 p-5 sm:flex-row sm:p-8">
                  {price != null && (
                    <div>
                      <span className="text-xs text-indigo-300 block">Total Paid Value</span>
                      <span className="text-3xl font-extrabold text-white mt-1 block">{price}</span>
                    </div>
                  )}
                  {ticket.fraudHeld ? (
                    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 max-w-xs" role="status">
                      <p className="text-sm font-semibold text-amber-800">Ticket held for review</p>
                      <p className="text-xs text-amber-700 mt-1">
                        The QR code is disabled while a payment review completes and this ticket
                        cannot be used for entry yet. You will be notified when the hold is lifted.
                      </p>
                    </div>
                  ) : ticket.qrValue ? (
                    <div className="bg-white p-3 rounded-2xl shadow-md">
                      {/* qr_code_data verbatim — the only canonical QR payload. */}
                      <QRCodeDisplay qrCodeData={ticket.qrValue} size={110} showDownload
                        label={`Ticket ${ticket.code || ticket.id} QR code`} />
                    </div>
                  ) : (
                    <div className="text-sm text-indigo-100">
                      <p>QR code not yet available.</p>
                      {ticket.code && <p className="mt-1 break-all">Show code <strong>{ticket.code}</strong> at the door.</p>}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="md:col-span-5 space-y-6" id="delivery-status-section">
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 sm:p-6">
                <h3 className="text-lg font-bold text-slate-900 mb-4 flex items-center gap-2">
                  <span>⚡</span> Multi-Channel Delivery Audit
                </h3>
                <p className="text-xs text-slate-500 mb-6">
                  Delivery status as reported by the server. Re-send if a channel has not arrived.
                </p>

                <div className="space-y-3">
                  {CHANNELS.map((channel) => {
                    const state = channelState(rawTicket, channel.key);
                    return (
                      <DeliveryMethodCard
                        key={channel.key}
                        method={channel.key}
                        recipient={state?.recipient}
                        detail={state?.timestamp ? `Receipt: ${state.timestamp}` : state ? null : 'Status not reported'}
                        deliveryStatus={state?.raw ? state.raw : state?.sent ? 'sent' : 'unknown'}
                        deliveryStatusLabel={state?.sent ? (channel.key === 'dashboard' ? 'Synced' : 'Dispatched') : state?.raw ? String(state.raw).replace(/_/g, ' ') : 'Not sent yet'}
                        actionLabel={resendingChannel === channel.key ? channel.busy : channel.action}
                        actionDisabled={resendingChannel !== null || !ticketRef}
                        onAction={() => triggerRedelivery(channel.key)}
                      />
                    );
                  })}
                </div>
                <h3 className="text-lg font-bold text-slate-900 mt-6 mb-3">Delivery attempts</h3>
                <DeliveryTimeline deliveryHistory={deliveryEvents} />
                <form onSubmit={handleResendToRecipient} className="mt-6 border-t border-slate-100 pt-4">
                  <h3 className="text-sm font-bold text-slate-900 mb-2">Send to a different recipient</h3>
                  <div className="flex flex-col gap-2">
                    <label className="text-xs font-medium text-slate-500" htmlFor="recipient-channel">Channel</label>
                    <select id="recipient-channel" value={recipientChannel}
                      onChange={(e) => setRecipientChannel(e.target.value)}
                      className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm">
                      <option value="email">Email</option>
                      <option value="sms">SMS</option>
                    </select>
                    <label className="text-xs font-medium text-slate-500" htmlFor="new-recipient">
                      {recipientChannel === 'email' ? 'New email address' : 'New phone number'}
                    </label>
                    <input id="new-recipient" type={recipientChannel === 'email' ? 'email' : 'tel'}
                      value={newRecipient} onChange={(e) => setNewRecipient(e.target.value)}
                      placeholder={recipientChannel === 'email' ? 'name@example.com' : '+234…'}
                      className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                    <button type="submit" disabled={resendingChannel !== null || !newRecipient.trim()}
                      className="inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-50">
                      {resendingChannel ? 'Sending…' : 'Resend to this recipient'}
                    </button>
                  </div>
                </form>
                <div className="mt-6 border-t border-slate-100 pt-4">
                  <h3 className="text-sm font-bold text-slate-900 mb-2">Troubleshooting</h3>
                  <ul className="list-disc pl-5 space-y-1 text-sm text-slate-600">
                    <li>Check your spam or junk folder for the ticket email.</li>
                    <li>Make sure the email address and phone number on your account are correct.</li>
                    <li>Re-send the ticket above, or send it to a different recipient.</li>
                    <li>
                      Review your{' '}
                      <Link to="/settings/delivery-settings" className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 underline">
                        delivery settings
                      </Link>{' '}
                      — a disabled method or scheduled timing can delay delivery.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
          </>
        )}
      </div>
    </div>
  );
};

export default TicketStatusPage;
