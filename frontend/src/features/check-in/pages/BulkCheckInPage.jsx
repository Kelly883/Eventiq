import React, { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, showToast } from '../../../lib/api';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner, OfflineIndicator } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import { SyncConflictDialog } from '../../offline/components/SyncConflictDialog';
import EventSelector from '../../analytics/components/EventSelector';
import { isValidScanPayload, normalizeManualCode } from '../utils/scanCode';
import { checkInVerdict } from '../utils/checkInErrors';

/** Parse pasted ticket codes: one per line, comma- or space-separated, deduped in order. */
export const parseTicketCodes = (text) => {
  const seen = new Set();
  const codes = [];
  for (const raw of String(text ?? '').split(/[\s,;]+/)) {
    const code = raw.trim();
    if (!code) continue;
    // Manual codes are case-insensitive: "tck-1" and "TCK-1" are the
    // same ticket and must not be scanned twice. QR payloads stay
    // verbatim (case-sensitive signature).
    const normalized = normalizeManualCode(code);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    codes.push(normalized);
  }
  return codes;
};

const MAX_BULK = 100;

/**
 * PRD 206 bulk check-in. Each code goes through the same enqueueScan
 * path as a door scan (server verdict online, encrypted offline queue
 * offline, idempotent client_mutation_id) — there is no separate bulk
 * endpoint that could bypass fraud/void/duplicate checks. Sequential
 * processing keeps verdicts attributable and progress honest.
 */
const BulkCheckInPage = () => {
  const { eventId: paramEventId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = paramEventId ?? searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  const [text, setText] = useState('');
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(null); // {done, total}
  const [results, setResults] = useState(null); // [{code,status,message}]
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const cooldownActive = cooldown > 0;
  useEffect(() => {
    if (!cooldownActive) return undefined;
    const timer = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldownActive]);
  const enqueueScan = useOfflineSyncStore((s) => s.enqueueScan);
  const isOnline = useOfflineSyncStore((s) => s.isOnline);
  const queue = useOfflineSyncStore((s) => s.queue);
  const syncQueue = useOfflineSyncStore((s) => s.syncQueue);
  const conflicts = useOfflineSyncStore((s) => s.conflicts) ?? [];
  const resolveConflict = useOfflineSyncStore((s) => s.resolveConflict);
  const isSyncing = useOfflineSyncStore((s) => s.isSyncing);
  const lastSyncAt = useOfflineSyncStore((s) => s.lastSyncAt);

  const codes = parseTicketCodes(text);
  const locked = !eventId || venue.notFound || venue.loading;

  const handleBulk = async () => {
    if (processing || locked || codes.length === 0) return;
    if (codes.length > MAX_BULK) {
      setError(`Maximum ${MAX_BULK} tickets per batch. You entered ${codes.length}.`);
      return;
    }
    if (codes.some((code) => !isValidScanPayload(code))) {
      setError('Invalid ticket ID format. Use one per line or comma-separated.');
      return;
    }
    setError('');
    setResults(null);
    setProcessing(true);
    const out = [];
    try {
      for (const code of codes) {
        setProgress({ done: out.length, total: codes.length });
        try {
          const verdict = await enqueueScan(code, Number(eventId));
          out.push({ code, status: verdict.status, message: verdict.message });
          // PRD 316: rate limiting stops the batch immediately.
          if (verdict.kind === 'rate-limited') {
            setCooldown(verdict.retryAfterSeconds || 60);
            break;
          }
        } catch (err) {
          const verdict = checkInVerdict(err);
          out.push({ code, status: 'failed', message: verdict.message });
          if (verdict.kind === 'rate-limited') {
            setCooldown(verdict.retryAfterSeconds || 60);
            break;
          }
        }
      }
      setProgress({ done: out.length, total: codes.length });
      setResults(out);
      const admitted = out.filter((r) => r.status === 'admitted').length;
      showToast('Bulk check-in complete', `${admitted} of ${out.length} admitted.`, admitted ? 'success' : 'warning');
    } finally {
      setProcessing(false);
    }
  };

  const downloadReport = async () => {
    if (exporting || !eventId) return;
    setExporting(true);
    setError('');
    setExportError(false);
    try {
      const response = await api.get('/venue/check-ins/export', {
        params: { event_id: eventId, format: 'json' },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `check-in-export-${eventId}.json`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

  const summary = results && {
    admitted: results.filter((r) => r.status === 'admitted').length,
    already: results.filter((r) => ['already-checked-in', 'duplicate', 'conflict'].includes(r.status)).length,
    queued: results.filter((r) => r.status === 'queued').length,
    failed: results.filter((r) => r.status === 'failed').length,
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <VenueDeskHeader eventId={eventId} />
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <Link to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'} className="inline-flex min-h-[44px] items-center text-slate-500 hover:text-slate-700 text-sm font-medium shrink-0">
            ← Back to events / check-in
          </Link>
          <div className="w-full min-w-0 max-w-xs flex-1">
            <EventSelector compact selectedEventId={eventId}
              onSelect={(id) => setSearchParams(id ? { eventId: id } : {})} />
          </div>
        </div>
        <EventContextBanner eventId={eventId} venue={venue}
          actionLabel="Bulk check-in for"
          noEventLabel="select an event above before bulk check-in." />
        <div>
          <h1 className="break-words text-2xl font-extrabold text-slate-900">Bulk check-in{venue.eventName ? ` — ${venue.eventName}` : ''}</h1>
          <p className="text-sm text-slate-500 mt-1">
            Paste ticket codes, one per line or comma-separated. Each code gets the same
            server verdict as a door scan; offline codes queue and sync when connection returns
            (queued is not admitted).
          </p>
        </div>
        <CheckInNavigation eventId={eventId} />
        <OfflineIndicator isOnline={isOnline} lastSyncAt={lastSyncAt} queueCount={queue.length} isSyncing={isSyncing} onSync={syncQueue} />
        <SyncConflictDialog
          conflict={conflicts[0] ?? null}
          remaining={Math.max(0, conflicts.length - 1)}
          onContinue={(id) => resolveConflict?.(id, 'continue')}
          onCancel={(id) => resolveConflict?.(id, 'cancel')}
        />

        {error && <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">{error}</div>}
        {exportError && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            Export failed. Try again.{' '}
            <button type="button" onClick={downloadReport} className="inline-flex min-h-[44px] items-center font-semibold underline">Retry</button>
          </div>
        )}

        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <label htmlFor="bulk-ticket-codes" className="block text-sm font-semibold text-slate-800">
            Ticket codes{codes.length ? ` (${codes.length} unique)` : ''}
          </label>
          <textarea id="bulk-ticket-codes" value={text} disabled={processing || locked}
            onChange={(e) => setText(e.target.value)} rows={8}
            placeholder={'TCK-1234\nTCK-5678, TCK-9012'}
            className="min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50" />
          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={handleBulk} disabled={processing || locked || cooldown > 0 || codes.length === 0}
              className="min-h-[48px] rounded-lg bg-indigo-600 px-6 font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
              {cooldown > 0 ? `Wait ${cooldown}s` : processing ? 'Checking in…' : 'Check In All'}
            </button>
            <button type="button" onClick={downloadReport} disabled={exporting || !eventId || venue.notFound}
              className="min-h-[48px] rounded-lg border border-slate-300 bg-white px-6 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {exporting ? 'Exporting…' : 'Download Report'}
            </button>
          </div>
          {processing && progress && (
            <div role="status" aria-label="Bulk check-in progress">
              <div role="progressbar" aria-label="Bulk check-in progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full bg-indigo-600 transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
              <p className="mt-1 text-sm text-slate-500">Processing {progress.done} of {progress.total}…</p>
            </div>
          )}
        </div>

        {summary && (
          <section aria-label="Bulk check-in summary" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
            <h2 className="font-bold text-slate-900">
              {summary.admitted} checked in successfully · {summary.already} already checked in ·{' '}
              {summary.failed} failed{summary.queued ? ` · ${summary.queued} queued offline (not admitted yet)` : ''}
            </h2>
            <ul className="divide-y divide-slate-100 text-sm">
              {results.map((r) => (
                <li key={r.code} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 break-all font-mono font-semibold">{r.code}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                    r.status === 'admitted' ? 'bg-green-100 text-green-800'
                      : r.status === 'queued' ? 'bg-amber-100 text-amber-800'
                        : r.status === 'failed' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-700'}`}>
                    {r.status === 'admitted' ? 'Admitted' : r.status === 'queued' ? 'Queued — not admitted'
                      : ['already-checked-in', 'duplicate', 'conflict'].includes(r.status) ? 'Already checked in' : 'Failed'}
                  </span>
                  <span className="min-w-0 break-words text-slate-500">{r.message}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};

export default BulkCheckInPage;
