import React, { useCallback, useRef, useState } from 'react';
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
  const inFlightRef = useRef(false);
  const lastScanRef = useRef({ code: null, at: 0 });
  const enqueueScan = useOfflineSyncStore((state) => state.enqueueScan);
  const isOnline = useOfflineSyncStore((state) => state.isOnline);


  const flashMessage = (type, text) => {
    if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
    setScanMessage({ type, text });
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
      flashMessage('error', `Rejected: “${code}” is not a valid ticket code or QR payload.`);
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
        flashMessage('warning', `${code}: ${result.message}`);
      } else {
        flashMessage('error', `Not admitted: ${code} — ${result.message}`);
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
    <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm flex flex-col md:flex-row gap-6">
      {/* Live camera viewfinder (real jsQR scanning) */}
      <div className="flex-1 max-w-sm mx-auto">
        <label className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-3 text-center">
          Live Camera Scanner
        </label>
        <CameraScanner onScan={handleScan} />
      </div>

      {/* Manual entry — same intake path as the camera */}
      <div className="flex-1 flex flex-col justify-between">
        <div>
          <h3 className="text-base font-bold text-slate-800 mb-1">Manual ticket entry</h3>
          <p className="text-xs text-slate-500 leading-relaxed mb-4">
            Type a ticket code (e.g. TCK-1234, case doesn&rsquo;t matter) when a QR code won&rsquo;t scan — it follows the exact same validation and offline queue as the camera.
          </p>

          <form onSubmit={onSubmitForm} className="flex gap-2 mb-5">
            <input
              type="text"
              aria-label="Ticket code"
              placeholder="Enter ticket code"
              value={inputCode}
              disabled={disabled}
              onChange={(e) => setInputCode(e.target.value)}
              className="min-h-[48px] flex-1 bg-slate-50 border border-slate-200 text-slate-700 text-base font-medium p-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 placeholder-slate-400"
            />
            <button
              type="submit"
              disabled={disabled || scanning || !inputCode.trim()}
              className="min-h-[48px] bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-base px-5 rounded-lg shadow-sm transition-all flex items-center disabled:opacity-50"
            >
              {scanning ? (isOnline ? 'Verifying…' : 'Queueing…') : 'Scan'}
            </button>
          </form>

          {duplicate && (
            <div className="mb-4"><DuplicateWarning fraudEvent={duplicate} onCancel={() => setDuplicate(null)} /></div>
          )}
          {scanMessage && (
            <div
              role="status"
              className={`mb-4 p-3 text-xs font-bold rounded-lg animate-fadeIn flex items-center gap-2 border ${
                scanMessage.type === 'error'
                  ? 'bg-rose-50 border-rose-100 text-rose-700'
                  : scanMessage.type === 'warning'
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-emerald-50 border-emerald-100 text-emerald-700'
              }`}
            >
              <span className="animate-ping h-1.5 w-1.5 bg-current rounded-full" />
              {scanMessage.text}
              {scanMessage.type === 'success' && eventId && (
                <a href={`/organizer/events/${eventId}/analytics`} className="ml-2 font-bold underline">
                  View Analytics
                </a>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 border-t border-slate-100 pt-4 text-[10px] text-slate-400 flex items-center justify-between">
          <span>Idempotency Protected</span>
          <span className="font-mono">v1.3.0-offline</span>
        </div>
      </div>
    </div>
  );
};

export default CheckInQRScanner;
