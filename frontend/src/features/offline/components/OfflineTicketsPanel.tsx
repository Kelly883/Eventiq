import React, { useEffect, useMemo, useState } from 'react';
import { useOfflineSync } from '../hooks/useOfflineSync';
import { getDeviceSecret } from '../services/deviceToken';
import { OfflineTicketCard } from './OfflineTicketCard';
import { DeviceOfflineToggle } from './DeviceOfflineToggle';
import { OfflineSyncStatus } from './OfflineSyncStatus';
import { OFFLINE_PURGED_EVENT } from '../services/clearOfflineData';

/**
 * My Tickets offline section: device toggle + sync status + cached
 * ticket cards (available with no connection once synced).
 */
export const OfflineTicketsPanel: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { tickets, events, tiers, lastSyncedAt, isSyncing, syncError, cacheError, syncRetryAttempt, sync, clearSyncError } = useOfflineSync();
  const [enabled, setEnabled] = useState<boolean>(() => Boolean(getDeviceSecret()));
  // Audit #90: a purge elsewhere (toggle off / logout) revokes the
  // in-memory enabled flag too, not just the stored secret.
  useEffect(() => {
    const onPurged = () => setEnabled(false);
    window.addEventListener(OFFLINE_PURGED_EVENT, onPurged);
    return () => window.removeEventListener(OFFLINE_PURGED_EVENT, onPurged);
  }, []);
  const eventById = useMemo(() => new Map(events.map((e) => [String(e.id), e])), [events]);
  const tierById = useMemo(() => new Map(tiers.map((t) => [String(t.id), t])), [tiers]);
  return (
    <section aria-label="Offline tickets" className={compact ? "mt-4 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5" : "mb-4 rounded-xl border border-slate-200 bg-slate-50 p-4"}>
      <div className={compact
        ? "flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3"
        : "flex flex-wrap items-center justify-between gap-3"}>
        <DeviceOfflineToggle initialEnabled={enabled} lastSyncAt={lastSyncedAt}
          onChange={(next) => { setEnabled(next); if (next) void sync(); }} />
        <OfflineSyncStatus isSyncing={isSyncing} lastSyncedAt={lastSyncedAt} syncError={syncError} cacheError={cacheError} syncRetryAttempt={syncRetryAttempt}
          onSync={() => void sync()} onDismissError={clearSyncError} compact={compact} />
      </div>
      {tickets.length > 0 ? (
        <div className="mt-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Cached tickets ({tickets.length}) — available offline
          </h2>
          {tickets.map((ticket) => (
            <OfflineTicketCard key={ticket.id} ticket={ticket}
              event={eventById.get(String(ticket.eventId)) ?? null}
              tier={ticket.ticketTierId ? tierById.get(String(ticket.ticketTierId)) ?? null : null}
              lastSyncedAt={lastSyncedAt} onRefresh={() => void sync()} />
          ))}
        </div>
      ) : (
        <p className={compact ? "mt-1.5 text-xs text-slate-500" : "mt-3 text-sm text-slate-500"}>
          {enabled
            ? 'No tickets cached yet — tap Sync Now while online to save them for offline use.'
            : 'Turn on offline tickets, then sync while online to view them without a connection.'}
        </p>)}
    </section>);
};
export default OfflineTicketsPanel;
