import React from 'react';
import { useParams, useNavigate, Navigate, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ticketKeys } from '../../../lib/queryKeys';
import { api } from '../../../lib/api';
import QRCodeDisplay from '../components/QRCodeDisplay';
import { normalizeTicket, formatEventDate } from '../../checkout/utils/checkoutFlow';

const TicketDetailPage = () => {
  const { ticketId } = useParams();
  const navigate = useNavigate();

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ticketKeys.detail(ticketId || ''),
    queryFn: async () => {
      if (!ticketId) return null;
      const response = await api.get(`/tickets/${ticketId}`);
      return response.data;
    },
    enabled: Boolean(ticketId),
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    retry: false,
  });

  if (!ticketId) {
    return <Navigate to="/my-tickets" replace />;
  }

  if (isLoading) {
    return (
      <div className="py-8 px-4">
        <div className="h-64 w-96 mb-4 bg-slate-200 rounded animate-pulse" />
        <div className="h-16 w-80 mb-2 bg-slate-200 rounded animate-pulse" />
        <div className="h-10 w-60 mb-2 bg-slate-200 rounded animate-pulse" />
        <div className="h-8 w-40 bg-slate-200 rounded animate-pulse" />
        <button
          onClick={() => navigate('/my-tickets', { replace: true })}
          className="mt-4 px-3 py-1 text-sm text-slate-400 cursor-not-allowed"
          disabled
        >
          Loading ticket details…
        </button>
      </div>
    );
  }

  if (isError || !data) {
    const isNotFound = error?.response?.status === 404;
    return (
      <div className="text-center py-12 px-4 bg-white rounded-xl border border-slate-200">
        <div className="text-5xl mb-4">{isNotFound ? '🔍' : '⚠️'}</div>
        <h2 className="text-xl font-bold text-slate-900 mb-2">
          {isNotFound ? 'Ticket Not Found' : 'Something Went Wrong'}
        </h2>
        <p className="text-slate-500 mb-6 max-w-sm mx-auto">
          {isNotFound
            ? `We couldn't find a ticket with ID "${ticketId}". It may have been removed or the ID might be incorrect.`
            : 'We were unable to load the ticket details. Please try again later.'}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <button
            onClick={() => navigate('/my-tickets', { replace: true })}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
          >
            ← Back to My Tickets
          </button>
          <Link
            to="/my-tickets/status"
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-white border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            🔍 Look Up by Code
          </Link>
        </div>
      </div>
    );
  }

  const ticket = normalizeTicket(data);
  const eventDate = formatEventDate(ticket.eventStart);

  return (
    <div className="py-6 px-4 bg-white rounded-xl border border-slate-200">
      <div className="mb-4">
        <p className="text-xl font-bold text-slate-800">
          {ticket.eventTitle || 'Event ticket'}
        </p>
        {ticket.tierName && <p className="text-sm text-slate-500">{ticket.tierName}</p>}
        {ticket.code && <p className="text-sm text-slate-500">Code: {ticket.code}</p>}
      </div>

      <div className="mb-6 space-y-1">
        {eventDate && <p className="text-sm text-slate-500">When: {eventDate}</p>}
        {ticket.eventVenue && <p className="text-sm text-slate-500">Where: {ticket.eventVenue}</p>}
        {ticket.attendeeName && <p className="text-sm text-slate-500">Attendee: {ticket.attendeeName}</p>}
        {ticket.attendeeEmail && <p className="text-sm text-slate-500">Email: {ticket.attendeeEmail}</p>}
        <p className="text-sm text-slate-500">
          Status: {ticket.fraudHeld ? 'Held for review' : ticket.checkedIn ? 'Checked in' : ticket.status || 'Unknown'}
          {ticket.checkedInAt ? ` (${formatEventDate(ticket.checkedInAt) || ticket.checkedInAt})` : ''}
        </p>
        {ticket.createdAt && (
          <p className="text-sm text-slate-500">
            Purchased: {new Date(ticket.createdAt).toLocaleDateString()}
          </p>
        )}
      </div>

      {/* QR encodes qr_code_data verbatim — the only canonical payload.
          Fraud-held tickets show no usable QR. */}
      <div className="mb-6">
        {ticket.fraudHeld ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4" role="status">
            <p className="text-sm font-semibold text-amber-800">Ticket held for review</p>
            <p className="text-sm text-amber-700 mt-1">
              This ticket is on hold while a payment review completes, so its QR code is
              disabled and it cannot be used for entry yet. You will be notified when the
              hold is lifted — contact support if you believe this is a mistake.
            </p>
          </div>
        ) : (
          <>
            <QRCodeDisplay value={ticket.qrValue} label={`Ticket ${ticket.code || ticket.id} QR code`} />
            {!ticket.qrValue && ticket.code && (
              <p className="text-sm text-slate-500 mt-2">
                Show code <strong>{ticket.code}</strong> at the door.
              </p>
            )}
          </>
        )}
      </div>

      {/* Refund only when the backend says refund_eligible; an existing
          request links to its status by refund_request_id. Transfer has
          no backend endpoint, so no transfer action is offered. */}
      {ticket.refundRequestId ? (
        <div className="mt-6 pt-4 border-t border-slate-100">
          <Link
            to={`/my-tickets/${ticketId}/refund-status?refundRequestId=${encodeURIComponent(ticket.refundRequestId)}`}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-indigo-600 hover:text-indigo-700 transition-colors"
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
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-indigo-600 hover:text-indigo-700 transition-colors"
          >
            Request Refund
          </button>
        </div>
      ) : null}
    </div>
  );
};

export default TicketDetailPage;
