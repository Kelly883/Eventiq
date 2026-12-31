import { useCallback, useEffect, useRef, useState } from 'react';
import type { OfflineEvent, OfflineSyncState, OfflineTicket, OfflineTier } from '../types';
import { syncOfflineTickets } from '../services/offlineSyncClient';
import { offlineTicketStore } from '../services/offlineTicketStore';
import { getDeviceSecret } from '../services/deviceToken';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { withSyncRetry } from '../services/syncRetry';
import { OFFLINE_PURGED_EVENT } from '../services/clearOfflineData';

/**
 * PRD 322: plain-language offline-sync errors. Server bodies and raw
 * network errors never reach the UI; quota/disabled get their own
 * actionable copy.
 */
export function offlineSyncErrorMessage(err: unknown): string {
  const e = err as {
    name?: string; code?: string; message?: string;
    response?: { status?: number; data?: { reason?: string } };
  } | null;
  if (e?.name === 'QuotaExceededError') {
    return 'Not enough storage to cache tickets. Please clear some data. This device is out of storage. Clear cached tickets below, free up space, then sync again.';
  }
  if (e?.response?.data?.reason === 'offline_disabled') {
    return 'Offline sync is disabled for this device.';
  }
  if (!e?.response) {
    if (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '')) {
      return 'Connection timeout. Check your connection and try again.';
    }
    return 'Check your connection and try again.';
  }
  return friendlyErrorMessage(err as never, 'Sync failed. Please try again.', {
    401: 'Your session expired. Please log in again to sync.',
    429: 'You are syncing too frequently. Please wait a few minutes and try again.',
    500: 'Something went wrong. Please try again later.',
    502: 'Something went wrong. Please try again later.',
    503: 'Something went wrong. Please try again later.',
  });
}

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
  cacheError: null,
  syncRetryAttempt: 0,
};

export const CORRUPTED_CACHE_MESSAGE =
  'Some cached ticket data was corrupted and has been cleared. Please sync again while online to rebuild it. Queued check-ins were not affected.';

/**
 * Unified offline sync (protocol v2): pages the canonical endpoint,
 * caches normalized events/tiers + flat tickets in IndexedDB, and
 * applies tombstones. lastSyncedAt only advances after the final
 * page, so a dropped connection mid-sync re-fetches the delta.
 */
export function useOfflineSync() {
  const [state, setState] = useState<OfflineSyncState>(initialState);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  // Audit #90 residual: purge generation. Turning offline mode off
  // (or logout) clears IndexedDB, but this hook's in-memory tickets
  // (QR data) survived on screen, and an in-flight sync/load could
  // repopulate state + cache after the purge. On purge: abort the
  // in-flight sync, bump the generation so late completions are
  // dropped, and reset to the empty initial state immediately.
  const purgeGenerationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const onPurged = () => {
      purgeGenerationRef.current += 1;
      abortRef.current?.abort();
      inFlightRef.current = null;
      autoSyncTriedRef.current = false;
      setCacheLoaded(true);
      setState({ ...initialState });
    };
    window.addEventListener(OFFLINE_PURGED_EVENT, onPurged);
    return () => window.removeEventListener(OFFLINE_PURGED_EVENT, onPurged);
  }, []);

  const autoSyncTriedRef = useRef(false);
  const [cacheLoaded, setCacheLoaded] = useState(false);
  const loadCached = useCallback(async () => {
    const generation = purgeGenerationRef.current;
    const [tickets, events, tiers, lastSyncedAt, syncVersion, isStale] = await Promise.all([
      offlineTicketStore.getTickets(),
      offlineTicketStore.getEvents(),
      offlineTicketStore.getTiers(),
      offlineTicketStore.getMetadata<string>('lastSyncedAt'),
      offlineTicketStore.getMetadata<number>('syncVersion'),
      offlineTicketStore.isCacheStale(),
    ]);
    if (generation !== purgeGenerationRef.current) return; // purged mid-load
    const corruption = offlineTicketStore.getCorruptionReport();
    setState((prev) => ({
      ...prev,
      tickets: tickets as OfflineTicket[],
      events: events as OfflineEvent[],
      tiers: tiers as OfflineTier[],
      lastSyncedAt,
      syncVersion: syncVersion ?? prev.syncVersion,
      isStale,
      cacheError: corruption ? CORRUPTED_CACHE_MESSAGE : prev.cacheError ?? null,
    }));
  }, []);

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
    setState((prev) => ({ ...prev, isSyncing: true, syncError: null, syncRetryAttempt: 0 }));
    // Overall abort so a wedged sync cannot leave isSyncing stuck;
    // per-request axios timeout (30s) bounds each page.
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = purgeGenerationRef.current;
    const abortTimer = setTimeout(() => controller.abort(), 5 * 60_000);
    try {
      const lastSyncAt = await offlineTicketStore.getMetadata<string>('lastSyncedAt');
      // PRD 322: transient failures auto-retry with exponential
      // backoff + jitter; restarting paging is safe (idempotent
      // upserts, lastSyncedAt advances only on the final page).
      const { deletedTicketIds, serverTime, syncVersion, syncedAt } = await withSyncRetry(async () => {
        let cursor: string | null = null;
        let deleted: string[] = [];
        let server: string | null = null;
        let version = 0;
        let synced: string | null = null;
        for (;;) {
          const payload = await syncOfflineTickets({ lastSyncAt, cursor, signal: controller.signal });
          // Purged mid-sync: never re-cache tickets after revoke.
          if (generation !== purgeGenerationRef.current) throw Object.assign(new Error('Offline data purged'), { name: 'AbortError' });
          await offlineTicketStore.applySyncPayload(payload);
          deleted = [...deleted, ...payload.deletedTicketIds];
          server = payload.serverTime;
          version = payload.syncVersion;
          synced = payload.lastSyncedAt;
          if (!payload.hasMore) break;
          cursor = payload.nextCursor;
        }
        return { deletedTicketIds: deleted, serverTime: server, syncVersion: version, syncedAt: synced };
      }, {
        onRetry: (attempt) => setState((prev) => ({ ...prev, syncRetryAttempt: attempt })),
        // Never retry after a purge: the device secret is gone and
        // a retry must not re-register/re-cache (audit #90).
        shouldContinue: () => generation === purgeGenerationRef.current,
      });

      const [tickets, events, tiers] = await Promise.all([
        offlineTicketStore.getTickets(),
        offlineTicketStore.getEvents(),
        offlineTicketStore.getTiers(),
      ]);

      if (generation !== purgeGenerationRef.current) return false;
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
        cacheError: null,
        syncRetryAttempt: 0,
      });
      offlineTicketStore.clearCorruptionReport();
      return true;
    } catch (error) {
      if (generation !== purgeGenerationRef.current) return false; // purged: stay empty
      setState((prev) => ({
        ...prev,
        isSyncing: false,
        syncRetryAttempt: 0,
        syncError: offlineSyncErrorMessage(error),
      }));
      return false;
    } finally {
      clearTimeout(abortTimer);
      if (abortRef.current === controller) abortRef.current = null;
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

  const clearSyncError = useCallback(() => {
    offlineTicketStore.clearCorruptionReport();
    setState((prev) => ({ ...prev, syncError: null, cacheError: null }));
  }, []);

  return { ...state, sync, loadCached, clearCached, clearSyncError };
}
