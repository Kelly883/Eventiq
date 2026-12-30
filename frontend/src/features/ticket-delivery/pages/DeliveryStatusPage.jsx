import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import { DeliveryMethodCard } from '../../delivery/components/DeliveryMethodCard';
import { DeliveryTimeline } from '../../delivery/components/DeliveryTimeline';

const DeliveryStatusPage = () => {
  const { ticketId } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [ticket, setTicket] = useState(null);
  const [resendingChannel, setResendingChannel] = useState(null);
  const [toast, setToast] = useState(null);

  const fetchTicket = React.useCallback(async (silent = false) => {
    if (!ticketId) return;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const response = await api.get(`/tickets/${encodeURIComponent(ticketId)}`);
      const payload = response?.data?.data ?? response?.data ?? null;
      if (payload && (payload.id != null || payload.code || payload.ticket_id)) {
        setTicket(payload);
      } else if (!silent) {
        setError(`No ticket found for code "${ticketId}".`);
      }
    } catch (err) {
      if (!silent) {
        const status = err?.response?.status;
        setError(
          status === 404
            ? `No ticket found for code "${ticketId}".`
            : 'Could not retrieve ticket. Please try again.'
        );
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => { fetchTicket(); }, [fetchTicket]);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  const triggerRedelivery = async (channel) => {
    // Resend targets the loaded ticket's own identity (code or id).
    const ticketRef = ticket?.code ?? ticket?.ticket_id ?? ticket?.id ?? ticketId;
    if (!ticketRef || resendingChannel) return;
    setResendingChannel(channel);
    try {
      const endpoint = channel === 'email' ? 'resend-email' : channel === 'sms' ? 'resend-sms' : 'resend-dashboard';
      await api.post(`/tickets/${encodeURIComponent(ticketRef)}/${endpoint}`);
      // Success only on backend success; refetch for the real status.
      showToast(`Ticket resend initiated via ${channel.toUpperCase()}.`);
      await fetchTicket(true);
    } catch (err) {
      showToast(err?.response?.data?.message || `Failed to re-deliver via ${channel.toUpperCase()}.`, 'error');
    } finally {
      setResendingChannel(null);
    }
  };

  return (
    <div className="py-10 px-4 sm:px-6 lg:px-8 font-sans">
      {toast && (
        <div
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
        <div className="mb-6">
          <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-900">
            ← Back to My Tickets
          </Link>
        </div>

        <div className="text-center mb-10">
          <h1 className="text-4xl font-extrabold text-slate-900 tracking-tight mb-2">
            Delivery Status
          </h1>
          <p className="text-lg text-slate-600">
            Track delivery for ticket: <span className="break-all font-mono font-semibold">{ticketId}</span>
          </p>
        </div>

        {loading && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 text-center sm:p-12">
            <div className="text-4xl mb-4">⏳</div>
            <p className="text-slate-600">Loading ticket details...</p>
          </div>
        )}

        {error && !loading && (
          <div className="bg-red-50 text-red-700 rounded-xl border border-red-200 p-6 text-center">
            <p className="font-medium">{error}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-3">
              <button type="button" onClick={() => fetchTicket()} disabled={loading}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
                Retry
              </button>
              <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-red-600 hover:text-red-800">
                ← Back to My Tickets
              </Link>
            </div>
          </div>
        )}

        {ticket && !loading && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 sm:p-6">
            <h2 className="text-lg font-bold text-slate-900 mb-4">Delivery Channels</h2>
            <div className="space-y-4">
              {['email', 'sms', 'dashboard'].map((channel) => {
                const reported = ticket.deliveryStatus?.[channel] ?? ticket.delivery_status?.[channel] ?? null;
                const status = reported && typeof reported === 'object'
                  ? { sent: Boolean(reported.sent ?? reported.delivered), raw: reported.status ?? null, recipient: reported.recipient ?? reported.to ?? null, timestamp: reported.timestamp ?? reported.sent_at ?? null }
                  : null;
                return (
                  <DeliveryMethodCard
                    key={channel}
                    method={channel}
                    recipient={status?.recipient}
                    detail={status?.timestamp ? `Receipt: ${status.timestamp}` : status ? null : 'Status not reported'}
                    deliveryStatus={status?.raw ? status.raw : status?.sent ? 'sent' : 'unknown'}
                    deliveryStatusLabel={status?.sent ? 'Dispatched' : status?.raw ? String(status.raw).replace(/_/g, ' ') : 'Not sent yet'}
                    actionLabel={resendingChannel === channel ? 'Sending...' : 'Resend'}
                    actionDisabled={resendingChannel !== null}
                    onAction={() => triggerRedelivery(channel)}
                  />
                );
              })}
            </div>

            <h2 className="text-lg font-bold text-slate-900 mt-8 mb-4">Delivery attempts</h2>
            <DeliveryTimeline deliveryHistory={Array.isArray(ticket.events) ? ticket.events : []} />

            <div className="mt-6 pt-6 border-t border-slate-200">
              <Link
                to={`/my-tickets/${ticketId}/status`}
                className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800"
              >
                View full ticket status →
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default DeliveryStatusPage;
