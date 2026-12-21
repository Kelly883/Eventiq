import React from 'react';
import type { SyncConflict } from '../services/offlineSyncStore';

/**
 * PRD 316: offline-sync conflict dialog, one conflict at a time.
 * The server record wins and cannot be overwritten from here:
 * - Duplicate check-in: staff may Continue anyway, which records a
 *   flagged local acknowledgement for organizer review only.
 * - Void / fraud / not-found: no override is offered.
 */
export const SyncConflictDialog: React.FC<{
  conflict: SyncConflict | null;
  remaining?: number;
  onContinue: (id: string) => void;
  onCancel: (id: string) => void;
}> = ({ conflict, remaining = 0, onContinue, onCancel }) => {
  if (!conflict) return null;
  const when = conflict.serverCheckedInAt
    ? new Date(conflict.serverCheckedInAt).toLocaleString()
    : null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Check-in conflict"
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
      >
        <h2 className="text-lg font-bold text-slate-900">Check-in conflict</h2>
        <p className="mt-2 text-sm text-slate-700">
          {conflict.canContinueAnyway
            ? <>This ticket was already checked in{when ? <> at {when}</> : null}. Continue anyway?</>
            : conflict.message}
        </p>
        <p className="mt-2 break-all font-mono text-xs text-slate-500">{conflict.ticketCode}</p>
        {conflict.canContinueAnyway ? (
          <p className="mt-2 text-sm text-slate-500">
            Continuing does not change the server record — the earlier
            check-in stands. It only records on this device, flagged for
            organizer review, that staff let the holder in.
          </p>
        ) : (
          <p className="mt-2 text-sm text-slate-500">
            This cannot be overridden at the door. Do not admit the holder;
            contact an organizer if they believe this is a mistake.
          </p>
        )}
        {remaining > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            {remaining} more conflict{remaining === 1 ? '' : 's'} to review after this one.
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button
            type="button"
            onClick={() => onCancel(conflict.id)}
            className="min-h-[44px] rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {conflict.canContinueAnyway ? 'Cancel' : 'Dismiss'}
          </button>
          {conflict.canContinueAnyway && (
            <button
              type="button"
              onClick={() => onContinue(conflict.id)}
              className="min-h-[44px] rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700"
            >
              Continue anyway
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
export default SyncConflictDialog;
