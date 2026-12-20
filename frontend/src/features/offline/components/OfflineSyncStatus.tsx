import React from 'react';
import { relativeTime } from './relativeTime';

export interface OfflineSyncStatusProps {
  isSyncing?: boolean;
  lastSyncedAt?: string | null;
  syncError?: string | null;
  onSync?: () => void;
}
/**
 * Sync status: compact badge on mobile, small panel on desktop.
 * Sync Now touch target ≥44px.
 */
export const OfflineSyncStatus: React.FC<OfflineSyncStatusProps> = ({
  isSyncing = false, lastSyncedAt, syncError, onSync,
}) => {
  const synced = relativeTime(lastSyncedAt);
  const message = isSyncing
    ? 'Syncing…'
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
    <div className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm md:rounded-lg md:px-4 md:py-3 ${tone}`}
      role="status" aria-live="polite" aria-busy={isSyncing}>
      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${isSyncing ? 'animate-pulse bg-blue-500' : syncError ? 'bg-red-500' : synced ? 'bg-emerald-500' : 'bg-slate-400'}`} />
      <span className="min-w-0 truncate">{message}</span>
      {onSync && (
        <button type="button" onClick={onSync} disabled={isSyncing}
          className="min-h-[44px] shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {isSyncing ? 'Syncing…' : 'Sync Now'}
        </button>)}
    </div>);
};
export default OfflineSyncStatus;
