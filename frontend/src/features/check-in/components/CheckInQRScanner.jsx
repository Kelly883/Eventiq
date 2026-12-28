import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import { isValidScanPayload, normalizeManualCode } from '../utils/scanCode';
import CameraScanner from './CameraScanner';
import DuplicateWarning from './DuplicateWarning';
import { showToast } from '../../../lib/api';

export const CheckInQRScanner = ({ eventId = null, onScanSettled = null, disabled = false }) => {
  const [inputCode, setInputCode] = useState('');
  const [scanMessage, setScanMessage] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [duplicate, setDuplicate] = useState(null);
  const messageTimerRef = useRef(null);
  const cameraRef = useRef(null);
  const [cooldown, setCooldown] = useState(0);
  const cooldownActive = cooldown > 0;
  useEffect(() => {
    if (!cooldownActive) return undefined;
    const timer = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldownActive]);
  const inFlightRef = useRef(false);
  const lastScanRef = useRef({ code: null, at: 0 });
  const enqueueScan = useOfflineSyncStore((state) => state.enqueueScan);
  const isOnline = useOfflineSyncStore((state) => state.isOnline);


  const flashMessage = (type, text, kind = null) => {
    if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
    setScanMessage({ type, text, kind });
    // Verdicts stay up longer than confirmations staff can glance at.
    messageTimerRef.current = setTimeout(() => setScanMessage(null), type === 'success' ? 4000 : 8000);
  };

  // Single intake path for BOTH camera scans and manual codes. Manual
  // codes are case-normalized (tck-1234 -> TCK-1234); QR payloads pass
  // through verbatim. Online, enqueueScan awaits the server verdict:
  // only 'admitted' is success — queued means NOT admitted yet.
  const handleScan = useCallback(async (rawCode) => {
    if (disabled) return false; // desk not validated/open yet
    const code = normalizeManualCode(rawCode);
    if (!code) return false;

    // PRD 232: debounce rapid re-scans / double submits — one API call
    // per code while a verdict is in flight or within 1.5s of the last.
    const now = Date.now();
    if (inFlightRef.current) return false;
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1500) return false;
    if (!isValidScanPayload(code)) {
      flashMessage('error', 'Invalid QR code. Try manual entry instead.', 'invalid');
      cameraRef.current?.start?.();
      return false;
    }

    inFlightRef.current = true;
    lastScanRef.current = { code, at: now };
    setScanning(true);
    try {
      const result = await enqueueScan(code, eventId);
      if (result.status === 'admitted') {
        const who = result.attendeeName ? `${result.attendeeName} (${code})` : code;
        const when = result.scannedAt ? new Date(result.scannedAt).toLocaleTimeString() : new Date().toLocaleTimeString();
        flashMessage('success', `Admitted: ${who} at ${when} — ${result.message}`);
        // PRD 261: confirmation toast with attendee + timestamp; the
        // inline verdict carries the View Analytics link (toasts are
        // text-only in this app).
        showToast('Check-in confirmed', `${who} checked in at ${when}.`, 'success');
      } else if (result.status === 'queued') {
        flashMessage('warning', `${code}: ${result.message}`, 'queued');
      } else {
        const kind = result.kind
          || (result.status === 'already-checked-in' || result.status === 'duplicate'
            ? 'already-checked-in' : null);
        if (kind === 'rate-limited') {
          setCooldown(result.retryAfterSeconds || 10);
        }
        flashMessage(
          kind === 'already-checked-in' || kind === 'expired' ? 'warning' : 'error',
          `Not admitted: ${code} — ${result.message}`,
          kind,
        );
      }
      if (result.status === 'duplicate' || result.status === 'already-checked-in') {
        setDuplicate({ riskLevel: 'high', ticketCode: code, message: result.message });
      } else {
        setDuplicate(null);
      }
      onScanSettled?.(result);
      return result.status === 'admitted' || result.status === 'queued';
    } finally {
      inFlightRef.current = false;
      setScanning(false);
    }
  }, [enqueueScan, eventId, onScanSettled, disabled]);

  const onSubmitForm = async (e) => {
    e.preventDefault();
    // Keep the typed code on failure so staff can correct/retry it.
    if (await handleScan(inputCode)) setInputCode('');
  };

  return (
    <div className="flex min-w-0 flex-col gap-6 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm sm:p-6 md:flex-row">
      {/* Live camera viewfinder (real jsQR scanning) */}
      <div className="mx-auto w-full min-w-0 max-w-sm flex-1">
        <p className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-3 text-center">
          Live camera scanner
        </p>
        <CameraScanner ref={cameraRef} onScan={handleScan} />
      </div>

      {/* Manual entry — same intake path as the camera */}
      <div className="flex min-w-0 flex-1 flex-col justify-between">
        <div>
          <h3 className="text-base font-bold text-slate-800 mb-1">Manual ticket entry</h3>
          <p className="text-sm text-slate-500 leading-relaxed mb-4">
            Type a ticket code (e.g. TCK-1234, case doesn&rsquo;t matter) when a QR code won&rsquo;t scan — it follows the exact same validation and offline queue as the camera.
          </p>

          <form onSubmit={onSubmitForm} className="mb-5 flex flex-wrap gap-2">
            <input
              type="text"
              aria-label="Ticket code"
              placeholder="Enter ticket code"
              value={inputCode}
              disabled={disabled}
              onChange={(e) => setInputCode(e.target.value)}
              className="min-h-[48px] min-w-0 flex-1 bg-slate-50 border border-slate-200 text-slate-700 text-base font-medium p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 placeholder-slate-400"
            />
            <button
              type="submit"
              disabled={disabled || scanning || cooldown > 0 || !inputCode.trim()}
              className="min-h-[48px] bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-base px-5 rounded-lg shadow-sm transition-all flex items-center disabled:opacity-50"
            >
              {cooldown > 0 ? `Wait ${cooldown}s` : scanning ? (isOnline ? 'Verifying…' : 'Queueing…') : 'Scan'}
            </button>
          </form>

          {duplicate && (
            <div className="mb-4"><DuplicateWarning fraudEvent={duplicate} onCancel={() => setDuplicate(null)} /></div>
          )}
          {scanMessage && (
            <div
              role="status"
              className={`mb-4 p-3 text-sm font-bold rounded-lg animate-fadeIn flex flex-wrap items-center gap-2 border ${
                scanMessage.type === 'error'
                  ? 'bg-rose-50 border-rose-100 text-rose-700'
                  : scanMessage.type === 'warning'
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-emerald-50 border-emerald-100 text-emerald-700'
              }`}
            >
              <span aria-hidden="true" className="animate-ping h-1.5 w-1.5 shrink-0 bg-current rounded-full" />
              {scanMessage.kind && (
                <span className={`rounded-full px-2 py-0.5 text-xs font-bold uppercase ${
                  scanMessage.kind === 'expired'
                    ? 'bg-gray-200 text-gray-700'
                    : scanMessage.kind === 'already-checked-in' || scanMessage.kind === 'queued' || scanMessage.kind === 'rate-limited'
                      ? 'bg-amber-200 text-amber-900'
                      : scanMessage.kind === 'admitted'
                        ? 'bg-emerald-200 text-emerald-900'
                        : 'bg-rose-200 text-rose-900'
                }`}>
                  {scanMessage.kind === 'already-checked-in' ? 'Already checked in'
                    : scanMessage.kind.replace(/-/g, ' ')}
                </span>
              )}
              {scanMessage.text}
              {cooldown > 0 && <span>Wait {cooldown}s</span>}
              {scanMessage.type === 'success' && eventId && (
                <a href={`/organizer/events/${eventId}/analytics`} className="ml-2 inline-flex min-h-[44px] items-center font-bold underline">
                  View Analytics
                </a>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
          <span>Idempotency protected</span>
          <span className="font-mono">v1.3.0-offline</span>
        </div>
      </div>
    </div>
  );
};

export default CheckInQRScanner;
