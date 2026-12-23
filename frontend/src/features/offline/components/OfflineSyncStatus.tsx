import React from 'react';
import { relativeTime } from './relativeTime';

export interface OfflineSyncStatusProps {
  isSyncing?: boolean;
  lastSyncedAt?: string | null;
  syncError?: string | null;
  /** PRD 322: corrupted-cache notice (dismissible, sync rebuilds). */
  cacheError?: string | null;
  /** PRD 322: auto-retry attempt in progress. */
  syncRetryAttempt?: number;
  onSync?: () => void;
  onDismissError?: () => void;
  /** Compact strip (My Tickets): full-width single row on mobile. */
  compact?: boolean;
}
/**
 * Sync status: compact badge on mobile, small panel on desktop.
 * Sync Now touch target ≥44px.
 */
export const OfflineSyncStatus: React.FC<OfflineSyncStatusProps> = ({
  isSyncing = false, lastSyncedAt, syncError, cacheError, syncRetryAttempt = 0, onSync, onDismissError, compact = false,
}) => {
  const synced = relativeTime(lastSyncedAt);
  const message = isSyncing
    ? (syncRetryAttempt > 0 ? `Connection problem — retrying automatically (attempt ${syncRetryAttempt + 1})…` : 'Syncing…')
    : syncError
      ? `Sync failed: ${syncError}`
      : synced
        ? `Last synced ${synced}`
        : 'Not synced yet';
  const tone = syncError && !isSyncing
    ? 'border-red-200 bg-red-50 text-red-800'
    : isSyncing
      ? 'border-blue-200 bg-blue-50 text-blue-800'
      : 'border-slate-200 bg-white text-slate-700';
  return (
    <div className={`${compact
        ? 'flex w-full min-w-0 flex-wrap items-center gap-2 rounded-2xl border px-3 py-2 text-sm sm:w-auto sm:rounded-full sm:py-1.5'
        : 'inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border px-3 py-1.5 text-sm md:rounded-lg md:px-4 md:py-3'} ${tone}`}
      role="status" aria-live="polite" aria-busy={isSyncing}>
      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${isSyncing ? 'animate-pulse bg-blue-500' : syncError ? 'bg-red-500' : synced ? 'bg-emerald-500' : 'bg-slate-400'}`} />
      <span className={compact ? "min-w-0 flex-1 break-words" : "min-w-0 break-words"}>{message}</span>
      {cacheError && !isSyncing && (
        <span role="alert" className="w-full break-words text-xs">{cacheError}</span>
      )}
      {syncError && !isSyncing && synced && (
        <span className="text-xs opacity-80">Last synced {synced}</span>
      )}
      {syncError && !isSyncing && /Something went wrong/i.test(syncError) && (
        <a href="/contact" className="shrink-0 font-semibold underline">Contact Support</a>
      )}
      {(syncError || cacheError) && !isSyncing && onDismissError && (
        <button type="button" onClick={onDismissError} aria-label="Dismiss sync error"
          className="min-h-[44px] shrink-0 rounded-lg px-2 text-xs font-semibold underline">
          Dismiss
        </button>
      )}
      {onSync && (
        <button type="button" onClick={onSync} disabled={isSyncing}
          className="min-h-[44px] shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {isSyncing ? 'Syncing…' : 'Sync Now'}
        </button>)}
    </div>);
};
export default OfflineSyncStatus;
