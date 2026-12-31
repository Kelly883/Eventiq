import React, { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Navigate, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ticketKeys } from '../../../lib/queryKeys';
import { api } from '../../../lib/api';
import { toast } from '../../../lib/toast';
import TicketCard from '../../checkout/components/TicketCard';
import { DeliveryTimeline } from '../../delivery/components/DeliveryTimeline';
import { DeliveryStatusBadge } from '../../delivery/components/DeliveryStatusBadge';
import { normalizeTicket, formatEventDate } from '../../checkout/utils/checkoutFlow';

const TicketDetailPage = () => {
  const { ticketId } = useParams();
  const navigate = useNavigate();
  const [shareNotice, setShareNotice] = useState('');
  const [resendBusy, setResendBusy] = useState(false);
  const [resendNotice, setResendNotice] = useState('');
  const shareBusyRef = useRef(false);

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ticketKeys.detail(ticketId || ''),
    queryFn: async () => {
      if (!ticketId) return null;
      const response = await api.get(`/tickets/${encodeURIComponent(ticketId)}/details`);
      return response.data;
    },
    enabled: Boolean(ticketId),
    staleTime: 2 * 60 * 1000, // PRD 231
    gcTime: 30 * 60 * 1000,
    retry: false,
  });

  const handled401Ref = useRef(null);
  useEffect(() => {
    if (!isError || error?.response?.status !== 401 || handled401Ref.current === error) return;
    handled401Ref.current = error;
    toast.error('Session expired. Please log in again.');
    navigate('/login');
  }, [isError, error, navigate]);

  const deliveryQuery = useQuery({
    queryKey: ['tickets', ticketId, 'delivery-status'],
    queryFn: async () => (await api.get(`/tickets/${encodeURIComponent(ticketId)}/delivery-status`)).data?.data ?? null,
    enabled: Boolean(ticketId),
    retry: false,
  });

  if (!ticketId) {
    return <Navigate to="/my-tickets" replace />;
  }

  if (isLoading) {
    return (
      <div className="py-8 px-4">
        <div className="mb-4 h-64 w-full max-w-sm rounded bg-slate-200 animate-pulse" />
        <div className="mb-2 h-16 w-80 max-w-full rounded bg-slate-200 animate-pulse" />
        <div className="mb-2 h-10 w-60 max-w-full rounded bg-slate-200 animate-pulse" />
        <div className="h-8 w-40 bg-slate-200 rounded animate-pulse" />
        <p role="status" className="mt-4 text-sm text-slate-500">
          Loading ticket details…
        </p>
      </div>
    );
  }

  if (isError || !data) {
    const isNotFound = error?.response?.status === 404;
    const isForbidden = error?.response?.status === 403;
    return (
      <div className="text-center py-12 px-4 bg-white rounded-xl border border-slate-200">
        {isNotFound ? <svg aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></svg> : <svg aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-amber-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 10v4M12 17.5h.01" /></svg>}
        <h2 className="text-xl font-bold text-slate-900 mb-2">
          {isNotFound ? 'Ticket not found' : isForbidden ? 'Access denied' : 'Something went wrong'}
        </h2>
        <p className="text-slate-500 mb-6 max-w-sm mx-auto">
          {isNotFound
            ? 'This ticket does not exist, or the link is incorrect. Check the code and try again.'
            : isForbidden
              ? "Access denied — you don't own this ticket"
              : 'We were unable to load the ticket details. Please try again later.'}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link
            to="/my-tickets"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
          >
            ← Back to My Tickets
          </Link>
          {!isNotFound && !isForbidden && (
            <button
              type="button"
              onClick={() => refetch()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-white border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Retry
            </button>
          )}
          <Link
            to="/my-tickets/status"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-white border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Look up by code
          </Link>
        </div>
      </div>
    );
  }

  const ticket = normalizeTicket(data);
  const eventDate = formatEventDate(ticket.eventStart, ticket.eventTimezone);
  const raw = data?.data ?? data ?? {};
  const related = Array.isArray(raw.relatedTickets ?? raw.related_tickets)
    ? (raw.relatedTickets ?? raw.related_tickets) : [];
  const delivery = deliveryQuery.data;
  const maskRecipient = (value) => {
    if (!value) return null;
    const str = String(value);
    if (str.includes('@')) {
      const [name, domain] = str.split('@');
      return `${name.slice(0, 2)}•••@${domain}`;
    }
    return str.length > 4 ? `•••${str.slice(-4)}` : '•••';
  };
  const deliveryFailed = String(delivery?.delivery_status || '').toLowerCase() === 'failed';

  const handleShare = async () => {
    if (shareBusyRef.current) return;
    shareBusyRef.current = true;
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: ticket.eventTitle || 'Event ticket', url });
        setShareNotice('Shared.');
      } else {
        await navigator.clipboard.writeText(url);
        setShareNotice('Link copied to clipboard.');
      }
    } catch {
      setShareNotice('Sharing was cancelled or is not available in this browser.');
    } finally {
      shareBusyRef.current = false;
    }
  };

  const handleResend = async () => {
    if (resendBusy) return;
    setResendBusy(true);
    setResendNotice('');
    try {
      await api.post(`/tickets/${encodeURIComponent(ticket.code ?? ticket.id)}/resend-delivery`, {});
      setResendNotice('Ticket resend queued.');
      deliveryQuery.refetch();
    } catch (err) {
      setResendNotice('Failed to resend. Try again.');
    } finally {
      setResendBusy(false);
    }
  };

  return (
    <div className="py-6 px-4 bg-white rounded-xl border border-slate-200">
      <nav aria-label="Ticket" className="mb-4 flex flex-wrap items-center gap-4 text-sm font-medium">
        <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center text-indigo-600 hover:text-indigo-800">
          ← Back to My Tickets
        </Link>
        <Link to="/events" className="inline-flex min-h-[44px] items-center text-slate-600 hover:text-slate-900">
          Browse Events
        </Link>
        <Link to="/cart" className="inline-flex min-h-[44px] items-center text-slate-600 hover:text-slate-900">
          View Cart
        </Link>
      </nav>
      <div className="mb-6 space-y-1">
        {ticket.attendeeName && <p className="text-sm text-slate-500">Attendee: {ticket.attendeeName}</p>}
        {ticket.attendeeEmail && <p className="break-all text-sm text-slate-500">Email: {ticket.attendeeEmail}</p>}
        {ticket.createdAt && (
          <p className="text-sm text-slate-500">
            Purchased: {new Date(ticket.createdAt).toLocaleDateString()}
          </p>
        )}
      </div>

      <div className="mb-6">
        <TicketCard
          ticket={{
            id: String(ticket.id ?? ticketId),
            eventId: String(ticket.eventId ?? ''),
            eventTitle: ticket.eventTitle || 'Event ticket',
            eventDate: ticket.eventStart || '',
            eventTimezone: ticket.eventTimezone || null,
            eventVenue: ticket.eventVenue || '',
            qrCodeData: ticket.qrValue || '',
            status: ticket.checkedIn ? 'Checked in' : ticket.status || 'unknown',
            fraudHeld: ticket.fraudHeld,
            code: ticket.code,
            deliveryStatus: deliveryQuery.data?.delivery_status ?? ticket.deliveryStatus,
          }}
          ticketTier={{ id: 0, name: ticket.tierName || 'Ticket', price: Number(ticket.tierPrice) || 0, currency: ticket.tierCurrency || 'NGN' }}
          lazyQr={false}
        />
        {!ticket.fraudHeld && !ticket.qrValue && ticket.code && (
          <p className="text-sm text-slate-500 mt-2">
            Show code <strong>{ticket.code}</strong> at the door.
          </p>
        )}
      </div>

      <section aria-label="Event details" className="mt-6 pt-4 border-t border-slate-100">
        <h2 className="text-base font-semibold text-slate-900 mb-2">Event</h2>
        {eventDate && <p className="text-sm text-slate-500">{eventDate}</p>}
        {raw.venue_address && <p className="text-sm text-slate-500">{raw.venue_address}</p>}
        {(raw.venue_address || ticket.eventVenue) && (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([ticket.eventVenue, raw.venue_address].filter(Boolean).join(', '))}`}
            target="_blank" rel="noreferrer"
            className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:underline"
          >
            Open in Maps
          </a>
        )}
        {raw.eventOrganizer && (
          <p className="mt-2 flex items-center gap-2 text-sm text-slate-600">
            {raw.organizer_avatar_url && (
              <img src={raw.organizer_avatar_url} alt="" className="h-6 w-6 rounded-full object-cover" />
            )}
            Organizer: {raw.eventOrganizer}
          </p>
        )}
      </section>

      <section aria-label="Ticket information" className="mt-6 pt-4 border-t border-slate-100">
        <h2 className="text-base font-semibold text-slate-900 mb-2">Ticket information</h2>
        <dl className="grid grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-2 [&_dd]:min-w-0 [&_dd]:break-words">
          <div><dt className="text-slate-500">Tier</dt><dd className="font-medium text-slate-800">{ticket.tierName || 'Ticket'}</dd></div>
          <div><dt className="text-slate-500">Ticket ID</dt><dd className="break-all font-medium text-slate-800">{ticket.code || ticket.id}</dd></div>
          <div><dt className="text-slate-500">Status</dt><dd className="font-medium text-slate-800 capitalize">{ticket.fraudHeld ? 'Held for review' : ticket.checkedIn ? 'Checked in' : ticket.status || 'Unknown'}</dd></div>
          {ticket.createdAt && <div><dt className="text-slate-500">Purchase date</dt><dd className="font-medium text-slate-800">{new Date(ticket.createdAt).toLocaleDateString()}</dd></div>}
          {ticket.orderId && <div><dt className="text-slate-500">Order ID</dt><dd className="font-medium text-slate-800 break-all">{ticket.orderId}</dd></div>}
          <div><dt className="text-slate-500">Seat</dt><dd className="font-medium text-slate-800">{[raw.section, raw.row, raw.seat_number ?? raw.seat].filter(Boolean).join(' · ') || 'No assigned seat (general admission)'}</dd></div>
        </dl>
        {ticket.checkedIn && (
          <p className="mt-3 text-sm text-slate-600" role="status">
            Checked in{ticket.checkedInAt ? ` at ${new Date(ticket.checkedInAt).toLocaleString()}` : ''}
            {raw.checked_in_by_name ? ` by ${raw.checked_in_by_name}` : ''}.
          </p>
        )}
      </section>

      <div className="sticky bottom-0 mt-6 flex flex-wrap gap-3 bg-white py-3">
        <button type="button" onClick={() => { refetch(); deliveryQuery.refetch(); }} disabled={isFetching}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50">
          {isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
        <button type="button" onClick={handleShare}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-indigo-600 text-indigo-600 text-sm font-semibold hover:bg-indigo-50">
          Share Ticket
        </button>
        <Link to="/help"
          className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50">
          Report Issue
        </Link>
        {shareNotice && <span role="status" className="self-center text-sm text-slate-600">{shareNotice}</span>}
      </div>

      <section aria-label="Delivery history" className="mt-6 pt-4 border-t border-slate-100">
        <div className="mb-3 flex items-center gap-3">
          <h2 className="text-base font-semibold text-slate-900">Delivery</h2>
          {deliveryQuery.data?.delivery_status && <DeliveryStatusBadge status={deliveryQuery.data.delivery_status} size="sm" />}
        </div>
        {delivery && (
          <div className="mb-3 text-sm text-slate-600">
            {delivery.delivery_method && <p>Method: <span className="capitalize">{delivery.delivery_method}</span></p>}
            {(delivery.recipient_email || delivery.recipient_phone) && (
              <p>Recipient: {maskRecipient(delivery.recipient_email || delivery.recipient_phone)}</p>
            )}
            {delivery.delivery_timestamp && <p>Delivered: {delivery.delivery_timestamp}</p>}
            {deliveryFailed && (
              <div className="mt-2 rounded-lg border border-red-200 bg-red-50 p-3" role="alert">
                <p className="text-red-700">{delivery.error_message || 'Delivery failed.'}</p>
                <button type="button" onClick={handleResend} disabled={resendBusy}
                  className="mt-2 min-h-[44px] px-3 py-1.5 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50">
                  {resendBusy ? 'Resending…' : 'Resend Ticket'}
                </button>
              </div>
            )}
            {resendNotice && <p role="status" className="mt-2">{resendNotice}</p>}
          </div>
        )}
        {deliveryQuery.isLoading ? (
          <DeliveryTimeline loading deliveryHistory={[]} />
        ) : deliveryQuery.isError ? (
          <div role="alert" className="text-sm text-red-700">
            <p>Couldn't load delivery history.</p>
            <button type="button" onClick={() => deliveryQuery.refetch()} className="mt-1 inline-flex min-h-[44px] items-center font-semibold underline">Retry</button>
          </div>
        ) : (
          <DeliveryTimeline deliveryHistory={Array.isArray(deliveryQuery.data?.delivery_history) ? deliveryQuery.data.delivery_history : []} />
        )}
      </section>

      {related.length > 0 && (
        <section aria-label="Other tickets from this order" className="mt-6 pt-4 border-t border-slate-100">
          <h2 className="text-base font-semibold text-slate-900 mb-2">Other tickets from this order</h2>
          <ul className="space-y-2">
            {related.map((r) => (
              <li key={r.id}>
                <Link to={`/my-tickets/${r.id}`} className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:underline">
                  {r.ticket_id || r.id}{r.status ? ` · ${r.status}` : ''}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Refund only when the backend says refund_eligible; an existing
          request links to its status by refund_request_id. Transfer has
          no backend endpoint, so no transfer action is offered. */}
      {ticket.refundRequestId ? (
        <div className="mt-6 pt-4 border-t border-slate-100">
          <Link
            to={`/my-tickets/${ticketId}/refund-status?refundRequestId=${encodeURIComponent(ticket.refundRequestId)}`}
            className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-indigo-600 hover:text-indigo-700 transition-colors"
          >
            View Refund Status{ticket.refundStatus ? ` (${ticket.refundStatus})` : ''}
          </Link>
        </div>
      ) : ticket.refundStatus ? (
        <div className="mt-6 pt-4 border-t border-slate-100">
          <p className="text-sm text-slate-500">Refund status: {ticket.refundStatus}</p>
        </div>
      ) : ticket.refundEligible ? (
        <div className="mt-6 pt-4 border-t border-slate-100">
          <button
            onClick={() => navigate(`/my-tickets/${ticketId}/refund-request`)}
            className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-indigo-600 hover:text-indigo-700 transition-colors"
          >
            Request Refund
          </button>
        </div>
      ) : null}
    </div>
  );
};

export default TicketDetailPage;
