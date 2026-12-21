import React, { useEffect, useState } from 'react';

/** Backoff before the next manual retry: 2s, 4s, 8s … capped at 30s. */
export const payoutRetryBackoffSeconds = (attempt) =>
  Math.min(2 ** Math.max(1, attempt), 30);

/**
 * PRD 319: payout/settlement action failure dialog. Shows the
 * plain-language reason and offers Retry — never an automatic retry,
 * because these actions move money; the admin/organizer confirms each
 * attempt, and a short backoff between attempts stops hammering a
 * struggling gateway (server cooling-off/retry budget still applies).
 */
const PayoutFailureDialog = ({ failure, busy = false, onRetry, onClose }) => {
  const attempt = failure?.attempt ?? 1;
  const [waitSeconds, setWaitSeconds] = useState(0);
  useEffect(() => {
    if (!failure) return undefined;
    setWaitSeconds(payoutRetryBackoffSeconds(attempt));
    const timer = setInterval(
      () => setWaitSeconds((s) => Math.max(0, s - 1)),
      1000,
    );
    return () => clearInterval(timer);
  }, [failure, attempt]);

  if (!failure) return null;
  const waiting = waitSeconds > 0;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Payout action failed"
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
      >
        <h2 className="text-lg font-bold text-slate-900">
          {failure.title || 'Payout action failed'}
        </h2>
        <p role="alert" className="mt-2 text-sm text-slate-700">{failure.message}</p>
        <p className="mt-2 text-sm text-slate-500">
          Nothing was charged or paid by this attempt. Retry only if the
          reason above looks temporary — the server still enforces
          cooling-off and retry limits.
        </p>
        {waiting && (
          <p role="status" className="mt-2 text-sm text-slate-500">
            Please wait {waitSeconds}s before retrying (attempt {attempt} failed).
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="min-h-[44px] rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onRetry}
            disabled={busy || waiting}
            className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {busy ? 'Retrying…' : waiting ? `Retry in ${waitSeconds}s` : 'Retry'}
          </button>
        </div>
      </div>
    </div>
  );
};
export default PayoutFailureDialog;
