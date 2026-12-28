import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { cameraErrorMessage } from '../utils/checkInErrors';

/*
 * Real camera QR scanner used by the check-in desk.
 *
 * Extracted from the former VenueCheckInPage (qr-code-ticketing) so the
 * unified /check-in desk hosts the actual gate scanner instead of the old
 * simulated viewfinder. Deliberately dumb: it detects codes and reports them
 * through `onScan(payloadString)`; validation, beeps and queueing stay with
 * the parent so manual entry and camera scans share one code path.
 *
 * The camera never starts on its own — staff press "Start Camera" (avoids a
 * surprise permission prompt and saves battery at quiet gates).
 */
const CameraScanner = forwardRef(({ onScan, debounceMs = 1500 }, ref) => {
  const [activeCamera, setActiveCamera] = useState(false);
  // null = not yet requested, true = granted, false = denied/unavailable
  const [hasPermission, setHasPermission] = useState(null);
  const [initializing, setInitializing] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  // PRD 315: 'denied' only for permission blocks (settings help applies);
  // other failures (in use / no camera) get their own message.
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [permissionState, setPermissionState] = useState(null); // granted|denied|prompt|null

  // Reflect the browser's own camera permission state when the
  // Permissions API supports it, and react if staff fix it in settings.
  useEffect(() => {
    let status = null;
    let cancelled = false;
    const onChange = () => { if (!cancelled && status) setPermissionState(status.state); };
    try {
      navigator.permissions?.query({ name: 'camera' }).then((result) => {
        if (cancelled) return;
        status = result;
        setPermissionState(result.state);
        result.addEventListener?.('change', onChange);
      }).catch(() => { /* Permissions API camera query unsupported */ });
    } catch { /* unsupported browser */ }
    return () => {
      cancelled = true;
      status?.removeEventListener?.('change', onChange);
    };
  }, []);
  const lastScanRef = useRef({ data: null, at: 0 });

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const requestRef = useRef(null);

  const stopCamera = useCallback(() => {
    if (requestRef.current) {
      cancelAnimationFrame(requestRef.current);
      requestRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const tracks = videoRef.current.srcObject.getTracks();
      tracks.forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
  }, []);

  // Capture a frame and look for a QR code with jsQR. On a hit: pause the
  // camera (prevents immediate rescans of the same badge) and report upward.
  const scanFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;

    if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        });

        if (code && code.data) {
          // Debounce rapid duplicate detections of the same badge.
          const now = Date.now();
          if (lastScanRef.current.data === code.data && now - lastScanRef.current.at < debounceMs) {
            requestRef.current = requestAnimationFrame(scanFrame);
            return;
          }
          lastScanRef.current = { data: code.data, at: now };
          setActiveCamera(false);
          onScan(code.data);
          return;
        }
      }
    }

    requestRef.current = requestAnimationFrame(scanFrame);
  }, [onScan, debounceMs]);

  useEffect(() => {
    if (!activeCamera) {
      stopCamera();
      return;
    }

    let cancelled = false;

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(cameraErrorMessage({ name: 'NotFoundError' }));
      setPermissionDenied(false);
      setHasPermission(false);
      return;
    }

    setInitializing(true);
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((stream) => {
        setInitializing(false);
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        setHasPermission(true);
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.setAttribute('playsinline', 'true');
          videoRef.current.play().catch((err) => console.error(err));
          requestRef.current = requestAnimationFrame(scanFrame);
        }
      })
      .catch((err) => {
        setInitializing(false);
        if (!cancelled) {
          setCameraError(cameraErrorMessage(err));
          setPermissionDenied(err?.name === 'NotAllowedError' || err?.name === 'SecurityError');
          setHasPermission(false);
        }
      });

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [activeCamera, scanFrame, stopCamera]);

  useEffect(() => stopCamera, [stopCamera]);

  // PRD 177 imperative API: start/stop + manual scanned-data injection.
  useImperativeHandle(ref, () => ({
    start: () => setActiveCamera(true),
    stop: () => setActiveCamera(false),
    setScannedData: (data) => { if (data) onScan(data); },
  }), [onScan]);

  return (
    <div>
      <div className="relative aspect-square w-full rounded-2xl bg-slate-900 overflow-hidden border border-slate-800 shadow-inner">
        <video
          ref={videoRef}
          className={`absolute inset-0 h-full w-full object-cover ${activeCamera && hasPermission ? '' : 'opacity-0'}`}
          muted
          playsInline
        />
        <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

        {/* Viewfinder guides — visible whenever the preview is live */}
        {activeCamera && hasPermission && (
          <>
            <div className="absolute inset-4 border-2 border-dashed border-white/40 rounded-xl pointer-events-none" aria-hidden="true" />
            {['top-3 left-3 border-t-4 border-l-4 rounded-tl-xl','top-3 right-3 border-t-4 border-r-4 rounded-tr-xl','bottom-3 left-3 border-b-4 border-l-4 rounded-bl-xl','bottom-3 right-3 border-b-4 border-r-4 rounded-br-xl'].map((c) => (
              <div key={c} aria-hidden="true" className={`absolute h-10 w-10 border-white pointer-events-none ${c}`} />
            ))}
            <div aria-hidden="true" className="absolute left-0 right-0 h-1 bg-rose-500 opacity-80 shadow-md shadow-rose-500/50 animate-bounce top-1/2 pointer-events-none" />
          </>
        )}

        {initializing && (
          <div role="status" className="absolute inset-0 flex items-center justify-center bg-slate-900/80 text-base font-bold text-white">Initializing camera…</div>
        )}
        {/* Idle: invite the staff member to start scanning */}
        {!activeCamera && hasPermission !== false && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6">
            <svg aria-hidden="true" className="h-10 w-10 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
            <p className="text-xs font-mono text-slate-400 uppercase tracking-widest text-center">
              {hasPermission === true ? 'Camera paused' : 'Camera ready'}
            </p>
            <button
              type="button"
              onClick={() => setActiveCamera(true)}
              className="min-h-[48px] px-6 py-3 bg-indigo-600 hover:bg-indigo-500 text-white text-base font-bold rounded-lg shadow transition-colors"
            >
              Start Camera
            </button>
          </div>
        )}

        {/* Denied / unavailable: point staff at manual entry instead of a dead end */}
        {hasPermission === false && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center">
            <svg aria-hidden="true" className="h-10 w-10 text-amber-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="m6 6 12 12" /></svg>
            <p className="text-sm text-amber-300 font-medium leading-relaxed">
              {cameraError || cameraErrorMessage(null)}
            </p>
            {(permissionDenied || permissionState === 'denied') && (
              <div className="max-w-sm text-left text-sm leading-relaxed text-slate-300">
                <p className="font-semibold text-slate-100">How to allow camera access</p>
                {/* Browsers do not let websites deep-link into site
                    settings, so give the exact taps instead of a dead
                    link (PRD 315). */}
                <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                  <li>Tap the lock / site-settings icon in the address bar.</li>
                  <li>Open <strong>Site settings</strong> (or <strong>Permissions</strong>).</li>
                  <li>Set <strong>Camera</strong> to <strong>Allow</strong> for this site.</li>
                  <li>Come back here and tap <strong>Try again</strong>.</li>
                </ol>
                {permissionState && (
                  <p className="mt-1 text-slate-400">Browser camera permission: {permissionState}</p>
                )}
              </div>
            )}
            <p className="text-sm text-slate-400">
              Use manual ticket entry below — it works exactly the same.
            </p>
            <button
              type="button"
              onClick={() => { setHasPermission(null); setPermissionDenied(false); setActiveCamera(true); }}
              className="mt-1 min-h-[48px] px-5 py-3 bg-slate-800 hover:bg-slate-700 text-slate-100 text-base font-bold rounded-lg border border-slate-600 transition-colors"
            >
              Try again
            </button>
          </div>
        )}

        {/* Live status strip */}
        {activeCamera && hasPermission && (
          <div className="absolute bottom-4 left-4 right-4 bg-slate-950/80 backdrop-blur-md px-3 py-1.5 rounded-lg border border-slate-800 flex items-center justify-between">
            <span role="status" className="text-sm text-slate-300 font-medium">Scanning for ticket QR codes…</span>
            <button
              type="button"
              onClick={() => setActiveCamera(false)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 text-sm font-bold text-rose-300 hover:text-rose-200 uppercase tracking-wider"
            >
              Stop
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
CameraScanner.displayName = 'CameraScanner';

export default CameraScanner;
