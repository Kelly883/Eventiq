import React, { useCallback, useEffect, useState } from 'react';
import { showToast } from '../../../lib/api';
import {
  assignEventStaff,
  fetchEventStaff,
  removeEventStaff,
  venueErrorMessage,
} from '../venueApi';

const staffUserId = (member) => member?.user_id ?? member?.user?.id ?? member?.id;
const staffName = (member) => member?.name ?? member?.user?.name ?? null;
const staffEmail = (member) => member?.email ?? member?.user?.email ?? null;

/**
 * Door-staff assignment for one event: assign by email, list, remove.
 * Used on the organizer event overview and in admin event moderation
 * (admins may assign for any event). 422 field errors from the API are
 * shown inline against the email field.
 */
const VenueStaffManager = ({ eventId }) => {
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState(null);
  const [assigning, setAssigning] = useState(false);
  const [removingId, setRemovingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setStaff(await fetchEventStaff(eventId));
    } catch (err) {
      setLoadError(venueErrorMessage(err, 'Could not load door staff.'));
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  const assign = async (e) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || assigning) return;
    setAssigning(true);
    setFieldError(null);
    try {
      await assignEventStaff(eventId, trimmed);
      setEmail('');
      showToast('Door staff assigned', `${trimmed} can now check in attendees for this event.`, 'success');
      await load();
    } catch (err) {
      const message = venueErrorMessage(err, 'Could not assign door staff.');
      if (err?.response?.status === 422) setFieldError(message);
      else showToast('Could not assign door staff', message, 'error');
    } finally {
      setAssigning(false);
    }
  };

  const remove = async (member) => {
    const userId = staffUserId(member);
    if (userId == null || removingId != null) return;
    if (!window.confirm(`Remove ${staffName(member) || staffEmail(member) || 'this person'} from door staff? They will lose check-in access for this event.`)) return;
    setRemovingId(userId);
    try {
      await removeEventStaff(eventId, userId);
      setStaff((prev) => prev.filter((m) => staffUserId(m) !== userId));
      showToast('Door staff removed', '', 'success');
    } catch (err) {
      showToast('Could not remove door staff', venueErrorMessage(err, 'Please try again.'), 'error');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Door staff">
      <h3 className="text-sm font-semibold text-slate-800">Door staff</h3>
      <p className="mt-1 text-sm text-slate-500">
        Assign check-in staff by the email on their EventIQ account. They will see this
        event in their venue dashboard, including while it is private or draft.
      </p>

      <form onSubmit={assign} className="mt-3 flex flex-wrap items-start gap-2">
        <div className="min-w-[min(220px,100%)] flex-1">
          <label htmlFor={`venue-staff-email-${eventId}`} className="sr-only">
            Staff email
          </label>
          <input
            id={`venue-staff-email-${eventId}`}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="staff@example.com"
            aria-invalid={Boolean(fieldError)}
            className="min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          {fieldError && (
            <p className="mt-1 text-sm text-red-700" role="alert">
              {fieldError}
            </p>
          )}
        </div>
        <button
          type="submit"
          disabled={assigning || !email.trim()}
          className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {assigning ? 'Assigning…' : 'Assign staff'}
        </button>
      </form>

      <div className="mt-4">
        {loading ? (
          <p className="text-sm text-slate-500" aria-busy="true">
            Loading door staff…
          </p>
        ) : loadError ? (
          <p className="text-sm text-red-700" role="alert">
            {loadError}{' '}
            <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={load}>
              Try again
            </button>
          </p>
        ) : staff.length === 0 ? (
          <p role="status" className="text-sm text-slate-500">No door staff assigned yet. Assign staff by email above.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {staff.map((member) => {
              const userId = staffUserId(member);
              const name = staffName(member);
              const memberEmail = staffEmail(member);
              return (
                <li key={userId ?? memberEmail} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-800">
                      {name || memberEmail || `User #${userId}`}
                    </p>
                    {name && memberEmail && (
                      <p className="truncate text-sm text-slate-500">{memberEmail}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => remove(member)}
                    disabled={removingId === userId}
                    aria-label={`Remove ${name || memberEmail || 'staff member'} from door staff`}
                    className="min-h-[44px] shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {removingId === userId ? 'Removing…' : 'Remove'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};

export default VenueStaffManager;
