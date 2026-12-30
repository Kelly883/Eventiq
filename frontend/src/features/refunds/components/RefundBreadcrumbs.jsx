import React from 'react';
import { Link } from 'react-router-dom';

/**
 * PRD 264 breadcrumbs: Home > My Tickets > [Event Name] > Refund
 * Request/Status. The event crumb links to the ticket detail when a
 * ticket id is known; without an event name it falls back to "Ticket".
 */
const RefundBreadcrumbs = ({ ticketId = null, eventName = null, current }) => (
  <nav aria-label="Breadcrumb" className="mb-3 text-sm text-slate-500">
    <ol className="flex flex-wrap items-center gap-1.5">
      <li><Link to="/" className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 hover:text-indigo-800">Home</Link></li>
      <li aria-hidden="true">›</li>
      <li><Link to="/my-tickets" className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 hover:text-indigo-800">My Tickets</Link></li>
      <li aria-hidden="true">›</li>
      <li>
        {ticketId ? (
          <Link to={`/my-tickets/${ticketId}`} className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 hover:text-indigo-800">
            {eventName || 'Ticket'}
          </Link>
        ) : (
          <span>{eventName || 'Ticket'}</span>
        )}
      </li>
      <li aria-hidden="true">›</li>
      <li aria-current="page" className="font-semibold text-slate-800">{current}</li>
    </ol>
  </nav>
);

export default RefundBreadcrumbs;
