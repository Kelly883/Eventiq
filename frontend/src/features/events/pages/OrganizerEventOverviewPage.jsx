import React from 'react';
import { Link } from 'react-router-dom';
import { useEventContext } from '../components/OrganizerEventLayout';
import { publishToggleStatus, rawEventStatus, isPendingReview, eventStatusDisplayLabel } from '../utils/eventStatus';
import VenueStaffManager from '../../venue-staff/components/VenueStaffManager';


// Inline SVG icons (no emoji): decorative, headings carry the meaning.
const CardIcon = ({ children }) => (
  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">{children}</svg>
);
const ICONS = {
  pencil: <CardIcon><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></CardIcon>,
  ticket: <CardIcon><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" /><path d="M13 5v2M13 11v2M13 17v2" /></CardIcon>,
  box: <CardIcon><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="M3 8l9 5 9-5M12 13v8" /></CardIcon>,
  money: <CardIcon><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></CardIcon>,
  chart: <CardIcon><path d="M3 3v18h18" /><path d="m7 14 4-4 3 3 5-6" /></CardIcon>,
  check: <CardIcon><circle cx="12" cy="12" r="9" /><path d="m8.5 12.5 2.5 2.5 5-5.5" /></CardIcon>,
};

const OrganizerEventOverviewPage = () => {
  const { event, eventId, togglePublish, togglingStatus } = useEventContext();

  return (
    <div>
      <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm min-w-0">
          <p className="font-semibold text-[#333333] break-words">{event.title}</p>
          <p className="text-xs text-[#999999]">{event.venue_name || event.venueName || 'No venue'} • {event.start_datetime ? new Date(event.start_datetime).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : (event.start_date || event.startDate || '')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded text-xs font-medium border ${isPendingReview(event) ? 'bg-amber-50 text-amber-700 border-amber-200' : rawEventStatus(event) === 'draft' ? 'bg-[#FFDA6B]/30 border-[#FFDA6B]' : 'bg-[#4ECDC4]/10 border-[#4ECDC4]/20'}`}>{eventStatusDisplayLabel(event)}</span>
          {publishToggleStatus(event) && togglePublish && (
            <button
              type="button"
              onClick={togglePublish}
              disabled={togglingStatus}
              className="inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold bg-[#4f46e5] text-white hover:bg-[#4338ca] disabled:opacity-50 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5] focus-visible:ring-offset-2"
            >
              {togglingStatus
                ? 'Updating...'
                : publishToggleStatus(event) === 'published'
                  ? 'Publish event'
                  : 'Unpublish'}
            </button>
          )}
        </div>
      </div>

      {isPendingReview(event) && (
        <div role="status" className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="font-semibold">Pending admin review.</span> This
          event was submitted for review and is not on sale yet. Once an
          admin approves it, it will be published automatically — you do
          not need to publish it again.
        </div>
      )}

      <div className="mt-6 grid md:grid-cols-2 gap-4">
        <Link to={`/organizer/events/${eventId}/edit`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.pencil}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Edit Event</h3>
          <p className="mt-1 text-xs text-[#999999]">Update title, description, venue, capacity and visibility.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">Open →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/ticketing`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.ticket}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Ticket Tiers</h3>
          <p className="mt-1 text-xs text-[#999999]">What you sell — tiers, prices, descriptions.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">Manage →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/inventory`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.box}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Inventory</h3>
          <p className="mt-1 text-xs text-[#999999]">How many — remaining stock and adjustments.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">Adjust →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/pricing`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.money}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Pricing Windows</h3>
          <p className="mt-1 text-xs text-[#999999]">When and how much — sales windows & rules. Preview how buyers see prices.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">Configure →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/analytics`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.chart}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Analytics</h3>
          <p className="mt-1 text-xs text-[#999999]">Sales velocity, conversion rates, and performance metrics.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">View →</span>
        </Link>
        {/* PRD 261/262: door entry point carrying this event into the desk. */}
        <Link to={`/venue/check-in/${eventId}`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#4f46e5]/50 hover:shadow-md transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#4f46e5] group-hover:text-white transition-colors">{ICONS.check}</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Start Check-In</h3>
          <p className="mt-1 text-xs text-[#999999]">Scan QR tickets and check attendees in at the door.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#4f46e5]">Check In →</span>
        </Link>
      </div>

      <div className="mt-6">
        <VenueStaffManager eventId={eventId} />
      </div>

      <p className="mt-4 text-center text-xs text-[#B3B3B3] break-all">Deep link: /organizer/events/{eventId}</p>
    </div>
  );
};

export default OrganizerEventOverviewPage;
