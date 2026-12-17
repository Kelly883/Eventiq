import { useCallback, useEffect, useState } from 'react';
import type { OfflineEvent, OfflineSyncState, OfflineTicket, OfflineTier } from '../types';
import { syncOfflineTickets } from '../services/offlineSyncClient';
import { offlineTicketStore } from '../services/offlineTicketStore';

const initialState: OfflineSyncState = {
  tickets: [],
  events: [],
  tiers: [],
  lastSyncedAt: null,
  isSyncing: false,
  syncError: null,
  syncVersion: 0,
  serverTime: null,
  deletedTicketIds: [],
  hasMore: false,
  nextCursor: null,
  isStale: true,
};

/**
 * Unified offline sync (protocol v2): pages the canonical endpoint,
 * caches normalized events/tiers + flat tickets in IndexedDB, and
 * applies tombstones. lastSyncedAt only advances after the final
 * page, so a dropped connection mid-sync re-fetches the delta.
 */
export function useOfflineSync() {
  const [state, setState] = useState<OfflineSyncState>(initialState);

  const loadCached = useCallback(async () => {
    const [tickets, events, tiers, lastSyncedAt, syncVersion, isStale] = await Promise.all([
      offlineTicketStore.getTickets(),
      offlineTicketStore.getEvents(),
      offlineTicketStore.getTiers(),
      offlineTicketStore.getMetadata<string>('lastSyncedAt'),
      offlineTicketStore.getMetadata<number>('syncVersion'),
      offlineTicketStore.isCacheStale(),
    ]);
    setState((prev) => ({
      ...prev,
      tickets: tickets as OfflineTicket[],
      events: events as OfflineEvent[],
      tiers: tiers as OfflineTier[],
      lastSyncedAt,
      syncVersion: syncVersion ?? prev.syncVersion,
      isStale,
    }));
  }, []);

  useEffect(() => {
    void loadCached().catch(() => undefined);
  }, [loadCached]);

  const sync = useCallback(async () => {
    setState((prev) => ({ ...prev, isSyncing: true, syncError: null }));
    try {
      const lastSyncAt = await offlineTicketStore.getMetadata<string>('lastSyncedAt');
      let cursor: string | null = null;
      let deletedTicketIds: string[] = [];
      let serverTime: string | null = null;
      let syncVersion = 0;
      let syncedAt: string | null = null;

      for (;;) {
        const payload = await syncOfflineTickets({ lastSyncAt, cursor });
        await offlineTicketStore.applySyncPayload(payload);
        deletedTicketIds = [...deletedTicketIds, ...payload.deletedTicketIds];
        serverTime = payload.serverTime;
        syncVersion = payload.syncVersion;
        syncedAt = payload.lastSyncedAt;
        if (!payload.hasMore) break;
        cursor = payload.nextCursor;
      }

      const [tickets, events, tiers] = await Promise.all([
        offlineTicketStore.getTickets(),
        offlineTicketStore.getEvents(),
        offlineTicketStore.getTiers(),
      ]);

      setState({
        tickets: tickets as OfflineTicket[],
        events: events as OfflineEvent[],
        tiers: tiers as OfflineTier[],
        lastSyncedAt: syncedAt,
        isSyncing: false,
        syncError: null,
        syncVersion,
        serverTime,
        deletedTicketIds,
        hasMore: false,
        nextCursor: null,
        isStale: false,
      });
    } catch (error) {
      const reason = (error as { response?: { data?: { reason?: string; message?: string } } })
        ?.response?.data;
      setState((prev) => ({
        ...prev,
        isSyncing: false,
        syncError:
          reason?.reason === 'offline_disabled'
            ? 'Offline sync is disabled for this device.'
            : (reason?.message ?? (error instanceof Error ? error.message : 'Sync failed')),
      }));
    }
  }, []);

  return { ...state, sync, loadCached };
}
