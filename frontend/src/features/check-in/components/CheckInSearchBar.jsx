import React, { useEffect, useRef, useState } from 'react';
import EmptyState from '../../../components/EmptyState';
import { api } from '../../../lib/api';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import { offlineTicketStore } from '../../offline/services/offlineTicketStore';
import CheckInTicketCard from './CheckInTicketCard';
import DuplicateWarning from './DuplicateWarning';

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
          onSearch?.(q, found);
        }
      } catch (err) {
        if (requestSeq.current === seq) {
          setResults([]);
          setSearched(true);
          setError(err?.response?.data?.message || 'Search failed. Please try again.');
        }
      } finally {
        if (requestSeq.current === seq) setLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query, eventId, minChars]);

  const [checkingInId, setCheckingInId] = useState(null);
  const [duplicate, setDuplicate] = useState(null);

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
    <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm">
      <h3 className="text-base font-bold text-slate-800 mb-2">Attendee Lookup List</h3>
      <p className="text-xs text-slate-500 mb-4 leading-relaxed">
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
        <span className="absolute left-3.5 top-3.5 text-slate-400 text-sm">🔍</span>
      </div>

      {notice && (
        <div role="status" className="mb-4 p-3 text-xs font-bold rounded-lg bg-indigo-50 border border-indigo-100 text-indigo-700">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 p-3 text-xs font-bold rounded-lg bg-rose-50 border border-rose-100 text-rose-700">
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
              isLoading={checkingInId === a.id}
              disabled={disabled || checkingInId !== null}
            />
          ))}
        </div>
      )}

      {!loading && searched && results.length === 0 && !error && (
        <EmptyState
          icon="🎫"
          title="No attendees found"
          description={`We couldn't find any registrations matching "${query}". Verify spelling or enter a fresh ticket code.`}
          actionLabel="Clear Search"
          onAction={() => setQuery('')}
        />
      )}

      {!query && (
        <div className="text-center py-6 text-xs text-slate-400 italic">
          Start typing above to search attendee records
        </div>
      )}
    </div>
  );
};

export default CheckInSearchBar;
