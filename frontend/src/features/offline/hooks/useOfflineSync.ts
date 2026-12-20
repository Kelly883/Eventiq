import { useCallback, useEffect, useRef, useState } from 'react';
import type { OfflineEvent, OfflineSyncState, OfflineTicket, OfflineTier } from '../types';
import { syncOfflineTickets } from '../services/offlineSyncClient';
import { offlineTicketStore } from '../services/offlineTicketStore';
import { getDeviceSecret } from '../services/deviceToken';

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
  const inFlightRef = useRef<Promise<boolean> | null>(null);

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

  const autoSyncTriedRef = useRef(false);
  const [cacheLoaded, setCacheLoaded] = useState(false);
  useEffect(() => {
    void loadCached()
      .catch(() => undefined)
      .finally(() => setCacheLoaded(true));
  }, [loadCached]);

  const sync = useCallback((): Promise<boolean> => {
    // Concurrent guard: double-tap / auto+manual overlap joins the
    // in-flight sync instead of paging the endpoint twice.
    if (inFlightRef.current) return inFlightRef.current;
    const run = (async () => {
    setState((prev) => ({ ...prev, isSyncing: true, syncError: null }));
    // Overall abort so a wedged sync cannot leave isSyncing stuck;
    // per-request axios timeout (30s) bounds each page.
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 5 * 60_000);
    try {
      const lastSyncAt = await offlineTicketStore.getMetadata<string>('lastSyncedAt');
      let cursor: string | null = null;
      let deletedTicketIds: string[] = [];
      let serverTime: string | null = null;
      let syncVersion = 0;
      let syncedAt: string | null = null;

      for (;;) {
        const payload = await syncOfflineTickets({ lastSyncAt, cursor, signal: controller.signal });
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
      return true;
    } catch (error) {
      const reason = (error as { response?: { data?: { reason?: string; message?: string } } })
        ?.response?.data;
      setState((prev) => ({
        ...prev,
        isSyncing: false,
        syncError:
          reason?.reason === 'offline_disabled'
            ? 'Offline sync is disabled for this device.'
            : ((error as { name?: string })?.name === 'QuotaExceededError'
              ? 'This device is out of storage for offline tickets. Clear cached tickets below, free up space, then sync again.'
              : (reason?.message ?? (error instanceof Error ? error.message : 'Sync failed'))),
      }));
      return false;
    } finally {
      clearTimeout(abortTimer);
    }
    })();
    inFlightRef.current = run;
    void run.finally(() => {
      if (inFlightRef.current === run) inFlightRef.current = null;
    });
    return run;
  }, []);

  // PRD 240: cache-first on open; if the cache is stale (>24h default),
  // the device has offline enabled, and we are online, refresh once.
  useEffect(() => {
    if (!cacheLoaded || autoSyncTriedRef.current || !state.isStale || state.isSyncing) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!getDeviceSecret()) return;
    autoSyncTriedRef.current = true;
    void sync();
  }, [cacheLoaded, state.isStale, state.isSyncing, sync]);

  // PRD 268: on reconnect, refresh cached tickets if older than 1 hour.
  const lastSyncedRef = useRef<string | null>(null);
  lastSyncedRef.current = state.lastSyncedAt;
  useEffect(() => {
    const onOnline = () => {
      const last = lastSyncedRef.current;
      if (!getDeviceSecret()) return;
      if (last && Date.now() - new Date(last).getTime() < 60 * 60 * 1000) return;
      void sync();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [sync]);

  /** Clear cached tickets/events/tiers + sync metadata on this device. */
  const clearCached = useCallback(async () => {
    await offlineTicketStore.clearAllStores();
    setState({ ...initialState });
  }, []);

  return { ...state, sync, loadCached, clearCached };
}
