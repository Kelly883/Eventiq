import React from 'react';
import { Link } from 'react-router-dom';
import { useEventContext } from '../components/OrganizerEventLayout';
import { publishToggleStatus, rawEventStatus, isPendingReview, eventStatusDisplayLabel } from '../utils/eventStatus';
import VenueStaffManager from '../../venue-staff/components/VenueStaffManager';

const OrganizerEventOverviewPage = () => {
  const { event, eventId, togglePublish, togglingStatus } = useEventContext();

  return (
    <div>
      <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm min-w-0">
          <p className="font-semibold text-[#333333] break-words">{event.title}</p>
          <p className="text-xs text-[#999999]">{event.venue_name || event.venueName || 'No venue'} • {event.start_date || event.startDate || ''}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded text-xs font-medium border ${isPendingReview(event) ? 'bg-amber-50 text-amber-700 border-amber-200' : rawEventStatus(event) === 'draft' ? 'bg-[#FFDA6B]/30 border-[#FFDA6B]' : 'bg-[#4ECDC4]/10 border-[#4ECDC4]/20'}`}>{eventStatusDisplayLabel(event)}</span>
          {publishToggleStatus(event) && togglePublish && (
            <button
              type="button"
              onClick={togglePublish}
              disabled={togglingStatus}
              className="inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold bg-[#FF6B6B] text-white hover:bg-[#D94545] disabled:opacity-50 shadow-sm"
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
        <Link to={`/organizer/events/${eventId}/edit`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">✎</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Edit Event</h3>
          <p className="mt-1 text-xs text-[#999999]">Update title, description, venue, capacity and visibility.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">Open →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/ticketing`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">🎟️</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Ticket Tiers</h3>
          <p className="mt-1 text-xs text-[#999999]">What you sell — tiers, prices, descriptions.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">Manage →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/inventory`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">📦</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Inventory</h3>
          <p className="mt-1 text-xs text-[#999999]">How many — remaining stock and adjustments.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">Adjust →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/pricing`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">💰</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Pricing Windows</h3>
          <p className="mt-1 text-xs text-[#999999]">When and how much — sales windows & rules. Preview how buyers see prices.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">Configure →</span>
        </Link>
        <Link to={`/organizer/events/${eventId}/analytics`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">📈</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Analytics</h3>
          <p className="mt-1 text-xs text-[#999999]">Sales velocity, conversion rates, and performance metrics.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">View →</span>
        </Link>
        {/* PRD 261/262: door entry point carrying this event into the desk. */}
        <Link to={`/venue/check-in/${eventId}`} className="bg-white rounded-xl border border-[#E3E4E6] p-6 shadow-sm hover:border-[#FF6B6B]/50 hover:shadow-md transition-all group">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#F7F8FA] border border-[#E3E4E6] group-hover:bg-[#FF6B6B] group-hover:text-white transition-colors">✅</div>
          <h3 className="mt-3 text-sm font-semibold text-[#333333]">Start Check-In</h3>
          <p className="mt-1 text-xs text-[#999999]">Scan QR tickets and check attendees in at the door.</p>
          <span className="mt-3 inline-flex text-xs font-medium text-[#FF6B6B]">Check In →</span>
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
