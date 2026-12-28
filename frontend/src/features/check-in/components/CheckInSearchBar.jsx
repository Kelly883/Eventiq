import React, { useEffect, useRef, useState } from 'react';
import EmptyState from '../../../components/EmptyState';
import { api } from '../../../lib/api';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import { offlineTicketStore } from '../../offline/services/offlineTicketStore';
import CheckInTicketCard from './CheckInTicketCard';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import DuplicateWarning from './DuplicateWarning';
import { voidErrorMessage } from '../utils/checkInErrors';

/**
 * Attendee lookup wired to the real search endpoint
 * (GET /venue/check-ins/search, same as CheckInSearchPage). Offline, it
 * searches the synced ticket cache instead. No mock attendees.
 */
export const CheckInSearchBar = ({ eventId = null, onScanSettled = null, disabled = false, placeholder = 'Search attendee name, email or ticket code…', minChars = 2, onSearch = null }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [searched, setSearched] = useState(false);
  const enqueueScan = useOfflineSyncStore((state) => state.enqueueScan);
  const requestSeq = useRef(0);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;

  useEffect(() => {
    const q = query.trim();
    if (q.length < minChars) {
      setResults([]);
      setSearched(false);
      setError('');
      return undefined;
    }
    const seq = ++requestSeq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        let found;
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const normalized = q.toLowerCase();
          const candidates = eventId
            ? await offlineTicketStore.getTicketsByEventId(eventId)
            : await offlineTicketStore.getTickets();
          found = candidates
            .filter((t) =>
              [t.ticket_code, t.attendeeName, t.qrCodeData]
                .some((v) => String(v ?? '').toLowerCase().includes(normalized)))
            .map((t) => ({
              id: t.id,
              eventId: t.event_id,
              ticketId: t.ticket_code,
              attendeeName: t.attendeeName,
              qrCodeData: t.fraudHeld ? null : t.qrCodeData,
              fraudHeld: Boolean(t.fraudHeld),
              status: t.status,
              tierName: t.tierName,
              eventTitle: t.eventTitle,
              checkedInAt: t.checkedInAt,
            }));
        } else {
          const response = await api.get('/venue/check-ins/search', {
            params: { q, event_id: eventId || undefined },
          });
          found = response.data?.results || [];
        }
        if (requestSeq.current === seq) {
          setResults(found);
          setSearched(true);
          onSearchRef.current?.(q, found);
        }
      } catch (err) {
        if (requestSeq.current === seq) {
          // PRD 316: previous results stay on screen on failure.
          setSearched(true);
          setError('Search failed. Please try again.');
        }
      } finally {
        if (requestSeq.current === seq) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query, eventId, minChars]);

  const [checkingInId, setCheckingInId] = useState(null);
  const [duplicate, setDuplicate] = useState(null);
  const [voidTarget, setVoidTarget] = useState(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  // Backend void is organizer/admin only (door staff refer fraudulent
  // tickets to a supervisor); only offer the action to those roles.
  const { user } = useAuthContext() || {};
  const canVoid = getUserRoles(user).some((r) => r === 'organizer' || r === 'admin');

  const handleVoid = async (e) => {
    e.preventDefault();
    if (!voidTarget || voidBusy || !voidReason.trim()) return;
    if (voidReason.trim().length > 500) {
      setError('Please provide a reason (max 500 characters)');
      return;
    }
    setError('');
    setVoidBusy(true);
    try {
      const ref = voidTarget.id ?? voidTarget.ticketId;
      const res = await api.post(`/tickets/${encodeURIComponent(ref)}/void`, { reason: voidReason.trim() });
      setResults((prev) => prev.map((r) => (r.id === voidTarget.id ? { ...r, status: 'void' } : r)));
      setNotice('Ticket voided successfully.');
      setVoidTarget(null);
      setVoidReason('');
      onScanSettled?.({ status: 'void' });
    } catch (err) {
      setError(voidErrorMessage(err));
    } finally {
      setVoidBusy(false);
    }
  };

  const handleManualCheckIn = async (attendee) => {
    if (attendee.fraudHeld || attendee.fraud_held) {
      setNotice('Ticket held for review — do not admit. Refer to a supervisor.');
      return;
    }
    const code = attendee.qrCodeData || attendee.ticketId;
    if (!code || checkingInId) return;
    setCheckingInId(attendee.id);
    try {
      // Online this awaits the server verdict; only 'admitted' marks
      // the attendee checked in. Queued/failed = not admitted.
      const result = await enqueueScan(code, eventId ?? attendee.eventId ?? null);
      setNotice(
        result.status === 'admitted'
          ? `Admitted: ${attendee.attendeeName || code} — ${result.message}`
          : result.status === 'queued'
            ? `${attendee.attendeeName || code}: ${result.message}`
            : `Not admitted: ${attendee.attendeeName || code} — ${result.message}`,
      );
      if (result.status === 'admitted') {
        setResults((prev) => prev.map((r) => (
          r.id === attendee.id ? { ...r, checkedInAt: r.checkedInAt || new Date().toISOString() } : r
        )));
        setQuery(''); // clear after a successful check-in (PRD 177)
      }
      if (result.status === 'duplicate' || result.status === 'already-checked-in') {
        setDuplicate({ riskLevel: 'high', ticketCode: attendee.ticketId || code, previousCheckedInAt: attendee.checkedInAt || null, message: result.message });
      }
      onScanSettled?.(result);
    } finally {
      setCheckingInId(null);
    }
  };

  return (
    <div className="min-w-0 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:p-6">
      <h3 className="text-base font-bold text-slate-800 mb-2">Attendee lookup</h3>
      <p className="text-sm text-slate-500 mb-4 leading-relaxed">
        Search for ticket holders by name, email, or ticket code to manually complete check-ins.
      </p>

      <div className="relative mb-5">
        <input
          type="text"
          placeholder={placeholder}
          disabled={disabled}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-h-[48px] w-full bg-slate-50 border border-slate-200 text-slate-700 text-base font-semibold p-3 pl-10 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 placeholder-slate-400 transition-all" aria-label="Search attendees"
        />
        <svg aria-hidden="true" className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></svg>
      </div>

      {query.trim().length > 0 && query.trim().length < minChars && (
        <p role="status" className="mb-4 text-sm text-slate-500">
          Search requires at least {minChars} characters.
        </p>
      )}
      {notice && (
        <div role="status" className="mb-4 p-3 text-sm font-bold rounded-lg bg-indigo-50 border border-indigo-100 text-indigo-700">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 p-3 text-sm font-bold rounded-lg bg-rose-50 border border-rose-100 text-rose-700">
          {error}
        </div>
      )}
      {duplicate && <div className="mb-4"><DuplicateWarning fraudEvent={duplicate} onCancel={() => setDuplicate(null)} /></div>}
      {loading && <div role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-slate-500"><span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />Searching…</div>}

      {!loading && results.length > 0 && (
        <div className="space-y-3 animate-fadeIn">
          {results.map((a) => (
            <CheckInTicketCard
              key={a.id}
              ticket={{ ...a, fraudHeld: Boolean(a.fraudHeld ?? a.fraud_held), tierName: a.tierName ?? a.tier_name ?? a.tier, eventTitle: a.eventTitle ?? a.event_title }}
              onCheckIn={() => handleManualCheckIn(a)}
              onVoid={canVoid ? () => { setVoidTarget(a); setVoidReason(''); } : undefined}
              isLoading={checkingInId === a.id}
              disabled={disabled || checkingInId !== null}
            />
          ))}
        </div>
      )}

      {voidTarget && (
        <form onSubmit={handleVoid} className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4" aria-label="Void ticket">
          <p className="text-sm font-bold text-red-800">
            Mark ticket {voidTarget.ticketId || voidTarget.id} void?
          </p>
          <label className="mt-2 block text-sm font-medium text-red-700" htmlFor="void-reason">Reason</label>
          <input
            id="void-reason" type="text" value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="e.g. Fraudulent ticket presented at door"
            className="mt-1 min-h-[48px] w-full rounded-lg border border-red-200 bg-white px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-red-500"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" disabled={voidBusy || !voidReason.trim()}
              className="min-h-[48px] rounded-lg bg-red-600 px-5 text-base font-bold text-white hover:bg-red-700 disabled:opacity-50">
              {voidBusy ? 'Voiding…' : 'Confirm Void'}
            </button>
            <button type="button" disabled={voidBusy} onClick={() => setVoidTarget(null)}
              className="min-h-[48px] rounded-lg border border-slate-300 bg-white px-5 text-base font-bold text-slate-700 disabled:opacity-50">
              Cancel
            </button>
          </div>
        </form>
      )}

      {!loading && searched && results.length === 0 && !error && (
        <EmptyState
          icon={<svg aria-hidden="true" className="h-8 w-8 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg>}
          title="No tickets found. Try a different search."
          description="Verify spelling or enter a fresh ticket code."
          actionLabel="Clear search"
          onAction={() => setQuery('')}
        />
      )}

      {!query && (
        <div className="text-center py-6 text-sm text-slate-500 italic">
          Start typing above to search attendee records
        </div>
      )}
    </div>
  );
};

export default CheckInSearchBar;
