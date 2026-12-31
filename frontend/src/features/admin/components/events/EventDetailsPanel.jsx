import React from 'react';
import VenueStaffManager from '../../../venue-staff/components/VenueStaffManager';
import { ConfirmDialog } from '../common/ConfirmDialog';

const DIALOGS = {
  approve: {
    title: (event) => `Approve and publish "${event.title}"?`,
    description:
      'This publishes the event: it becomes publicly visible and tickets can be sold. Only approve after checking the listing, pricing and organizer details.',
    confirmLabel: 'Approve & publish',
    destructive: false,
    requireReason: false,
  },
  flag: {
    title: (event) => `Flag "${event.title}"?`,
    description:
      'Flagging moves the event out of published status while it is reviewed, so it is no longer publicly listed or sellable until unflagged. The reason is recorded in the audit log.',
    confirmLabel: 'Flag event',
    destructive: false,
    requireReason: true,
  },
  unflag: {
    title: (event) => `Unflag "${event.title}"?`,
    description:
      'Unflagging returns the event to published status — publicly visible and sellable again — even if it was a draft before it was flagged.',
    confirmLabel: 'Unflag & publish',
    destructive: false,
    requireReason: false,
  },
  cancel: {
    title: (event) => `Cancel "${event.title}"?`,
    description:
      'Cancelling is permanent in this console: the event leaves public listings and ticket sales stop. If the event has paid sales, a second admin must approve before it takes effect. It does NOT refund existing ticket holders automatically — refunds must be processed separately from the refunds dashboard. The reason is recorded in the audit log.',
    confirmLabel: 'Cancel event',
    destructive: true,
    requireReason: true,
  },
};

export const EventDetailsPanel = ({ event, loading, notes, onApprove, onFlag, onUnflag, onCancel, actionError, actionNotice }) => {
  const [dialog, setDialog] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  if (loading && !event) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  if (!event) return <div className="text-sm text-gray-500">Select an event</div>;

  const handlers = { approve: onApprove, flag: onFlag, unflag: onUnflag, cancel: onCancel };
  const config = dialog ? DIALOGS[dialog] : null;

  const confirm = async (reason) => {
    setBusy(true);
    try {
      await handlers[dialog]?.(event.id, reason || undefined);
      setDialog(null);
    } catch {
      // actionError from the hook is shown in the dialog and panel.
    } finally {
      setBusy(false);
    }
  };

  const btn = 'min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded text-white text-sm';
  return (
    <div className="min-w-0 break-words p-4 border rounded">
      <div className="font-semibold text-gray-900">{event.title ?? 'Event'}</div>
      <div className="text-sm text-gray-600 mt-1">Status: {event.status === 'pending_review' ? 'pending review' : (event.status ?? '—')} · Organizer: {event.organizerName ?? '—'}</div>
      <div className="text-sm text-gray-600 mt-1">
        Tickets sold: {event.ticketsSold} · Attendees: {event.attendeeCount} · Revenue: {event.revenue}
      </div>
      {event.venueName && <div className="text-sm text-gray-600 mt-1">Venue: {event.venueName}</div>}
      {event.status === 'pending_review' && (
        <div className="text-sm text-amber-700 mt-1">Pending admin review — not publicly visible or on sale yet.</div>
      )}
      {event.status === 'draft' && (
        <div className="text-sm text-amber-700 mt-1">Draft — not publicly visible yet.</div>
      )}
      {event.flagReason && (
        <div className="text-sm text-amber-700 mt-1">
          Flagged{event.flagDate ? ` on ${new Date(event.flagDate).toLocaleString()}` : ''}: {event.flagReason}
        </div>
      )}
      {event.moderationReason && event.status === 'cancelled' && (
        <div className="text-sm text-red-700 mt-1">Cancellation reason: {event.moderationReason}</div>
      )}
      {actionError && <div className="text-sm text-red-700 mt-2" role="alert">{actionError}</div>}
      {actionNotice && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mt-2" role="status">
          {actionNotice}
        </div>
      )}
      {/* Admins may assign door staff for any event. */}
      <div className="mt-4">
        <VenueStaffManager eventId={event.id} />
      </div>
      <div className="mt-3 flex gap-2 flex-wrap">
        {(event.status === 'pending_review' || event.status === 'draft' || event.status === 'flagged') && (
          <button type="button" className={`${btn} bg-green-700`} onClick={() => setDialog('approve')}>
            Approve &amp; publish
          </button>
        )}
        {event.status !== 'flagged' && event.status !== 'cancelled' && (
          <button type="button" className={`${btn} bg-amber-600`} onClick={() => setDialog('flag')}>
            Flag event
          </button>
        )}
        {event.status === 'flagged' && (
          <button type="button" className={`${btn} bg-gray-900`} onClick={() => setDialog('unflag')}>
            Unflag event
          </button>
        )}
        {event.status !== 'cancelled' && (
          <button type="button" className={`${btn} bg-red-600`} onClick={() => setDialog('cancel')}>
            Cancel event
          </button>
        )}
      </div>
      {config && (
        <ConfirmDialog
          open
          title={config.title(event)}
          description={config.description}
          confirmLabel={config.confirmLabel}
          destructive={config.destructive}
          requireReason={config.requireReason}
          reasonLabel="Reason (recorded in the audit log)"
          initialReason={(notes ?? '').trim()}
          busy={busy}
          error={actionError ?? ''}
          onConfirm={confirm}
          onCancel={() => setDialog(null)}
        />
      )}
    </div>
  );
};
