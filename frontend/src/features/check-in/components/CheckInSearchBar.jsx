import React, { useEffect, useRef, useState } from 'react';
import EmptyState from '../../../components/EmptyState';
import { api } from '../../../lib/api';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import { offlineTicketStore } from '../../offline/services/offlineTicketStore';

/**
 * Attendee lookup wired to the real search endpoint
 * (GET /venue/check-ins/search, same as CheckInSearchPage). Offline, it
 * searches the synced ticket cache instead. No mock attendees.
 */
export const CheckInSearchBar = ({ eventId = null, onScanSettled = null, disabled = false }) => {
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
    if (q.length < 2) {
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
              qrCodeData: t.qrCodeData,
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
    }, 400);
    return () => clearTimeout(timer);
  }, [query, eventId]);

  const [checkingInId, setCheckingInId] = useState(null);

  const handleManualCheckIn = async (attendee) => {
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
          placeholder="Search attendee name or code..."
          disabled={disabled}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold p-3 pl-10 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 placeholder-slate-400 transition-all"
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
      {loading && <div className="text-center py-6 text-xs text-slate-400">Searching…</div>}

      {!loading && results.length > 0 && (
        <div className="border border-slate-100 rounded-xl overflow-hidden divide-y divide-slate-100 animate-fadeIn">
          {results.map((a) => (
            <div key={a.id} className="p-4 flex items-center justify-between hover:bg-slate-50 transition-all">
              <div>
                <span className="font-bold text-slate-800 text-sm block">{a.attendeeName || 'Unknown attendee'}</span>
                <span className="text-xs font-mono text-slate-400">{a.ticketId || a.qrCodeData}</span>
              </div>
              <div className="flex items-center gap-3">
                <span className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider ${
                  a.checkedInAt ? 'bg-emerald-50 text-emerald-600 border border-emerald-100' : 'bg-slate-100 text-slate-500'
                }`}>
                  {a.checkedInAt ? 'Checked In' : 'Not Checked In'}
                </span>
                {!a.checkedInAt && (
                  <button
                    onClick={() => handleManualCheckIn(a)}
                    disabled={disabled || checkingInId !== null}
                    className="px-3 py-1 bg-indigo-50 hover:bg-indigo-600 text-indigo-600 hover:text-white font-bold text-xs rounded border border-indigo-100 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {checkingInId === a.id ? 'Verifying…' : 'Check In'}
                  </button>
                )}
              </div>
            </div>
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
