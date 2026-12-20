import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { onlineManager } from '@tanstack/react-query';
import { api, showToast } from '../../../lib/api';
import { indexedDbStore } from './indexedDbStore';
import { offlineTicketStore } from './offlineTicketStore';
import {
  applyDueOfflineOperations,
  enqueueOfflineOperation,
  syncOfflineTickets,
} from './offlineSyncClient';
import { getDeviceToken } from './deviceToken';
import { checkInVerdict } from '../../check-in/utils/checkInErrors';

export interface QueuedCheckIn {
  id: string; // client-side generated UUID or timestamp
  ticketCode: string;
  eventId: number | string;
  scannedAt: string;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  error?: string;
  retryCount: number;
}

export interface EnqueueScanResult {
  /**
   * admitted: server confirmed the check-in (online verdict).
   * failed: server rejected it (invalid/held/already used...) — NOT admitted.
   * queued: stored locally, no server verdict yet — NOT admitted.
   */
  status: 'admitted' | 'failed' | 'queued' | 'duplicate' | 'already-checked-in';
  message: string;
  /** PRD 315 verdict kind for colour-coding / rate-limit cooldown. */
  kind?: string;
  retryAfterSeconds?: number;
  /** PRD 261: attendee name from the synced ticket cache, when known. */
  attendeeName?: string | null;
  /** PRD 261: scan timestamp (ISO) for the confirmation toast. */
  scannedAt?: string;
}

export interface SyncOutcome {
  status: 'synced' | 'failed';
  error?: string;
}

interface OfflineCheckInStoreState {
  queue: QueuedCheckIn[];
  history: QueuedCheckIn[];
  isOnline: boolean;
  isSyncing: boolean;
  clockDriftOffset: number;
  lastSyncAt: string | null;
  syncVersion: number;
  syncError: string | null;
  isStale: boolean;
  
  // Actions
  setOnlineStatus: (isOnline: boolean) => void;
  enqueueScan: (ticketCode: string, eventId: number | string | null) => Promise<EnqueueScanResult>;
  syncQueue: () => Promise<Record<string, SyncOutcome>>;
  syncTickets: () => Promise<void>;
  clearSyncedHistory: () => void;
  removeFailedScan: (id: string) => Promise<void>;
  loadOfflineQueue: () => Promise<void>;
  resetOfflineState: () => void;
  calculateClockDrift: () => Promise<void>;
}

// Client mutation id: uniqueness only (server idempotency key), but
// use WebCrypto where available rather than Math.random.
let idCounter = 0;
const generateId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${(idCounter += 1)}`;

let syncTicketsInFlight: Promise<void> | null = null;

export const useOfflineSyncStore = create<OfflineCheckInStoreState>()(
  persist(
    (set, get) => ({
      queue: [],
      history: [],
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      isSyncing: false,
      clockDriftOffset: 0,
      lastSyncAt: null,
      syncVersion: 0,
      syncError: null,
      isStale: true,

      setOnlineStatus: (isOnline) => {
        // Sync with React Query onlineManager
        onlineManager.setOnline(isOnline);
        
        const previousOnline = get().isOnline;
        set({ isOnline });

        // If transitioning from offline to online, trigger queue sync automatically
        if (isOnline && !previousOnline) {
          const queued = get().queue.length;
          void get().syncQueue().then((outcomes) => {
            // PRD 262: confirm the reconnect sync, but only when scans
            // were actually waiting — a bare reconnect is not news.
            if (!queued) return;
            const synced = Object.values(outcomes).filter((o) => o.status === 'synced').length;
            const failed = Object.values(outcomes).filter((o) => o.status === 'failed').length;
            if (synced > 0) {
              showToast('Back online — check-ins synced',
                `${synced} queued check-in${synced === 1 ? '' : 's'} confirmed by the server.${failed ? ` ${failed} rejected — see Recent Scans.` : ''}`,
                failed ? 'warning' : 'success');
            } else if (failed > 0) {
              showToast('Back online — sync finished with rejections',
                `${failed} queued check-in${failed === 1 ? ' was' : 's were'} rejected — see Recent Scans.`, 'warning');
            }
          });
        }
      },

      calculateClockDrift: async () => {
        if (!get().isOnline) return;
        try {
          const startTime = Date.now();
          // Fast HEAD or GET request to server
          const response = await api.get('/api/events/1/pricing', {
            headers: { 'Cache-Control': 'no-cache' }
          });
          const endTime = Date.now();
          const serverDateHeader = response.headers['date'];

          if (serverDateHeader) {
            const serverTime = new Date(serverDateHeader).getTime();
            // Estimate round-trip latency (rtt/2)
            const latency = (endTime - startTime) / 2;
            const adjustedServerTime = serverTime + latency;
            const drift = adjustedServerTime - endTime;
            
            set({ clockDriftOffset: drift });
            console.log(`Clock drift offset synchronized: ${drift}ms (Latency: ${latency}ms)`);
          }
        } catch (err) {
          console.warn('Lightweight NTP sync failed, defaulting drift to 0ms:', err);
        }
      },

      loadOfflineQueue: async () => {
        const checkins = await indexedDbStore.getAllCheckIns();
        if (checkins && checkins.length > 0) {
          // Merge with in-memory queue (dedupe by id) instead of replacing.
          set((state) => {
            const known = new Set(state.queue.map((q) => q.id));
            return { queue: [...state.queue, ...checkins.filter((c) => !known.has(c.id))] };
          });
          if (get().isOnline) get().syncQueue();
        }
      },

      enqueueScan: async (ticketCode, eventId) => {
        const code = String(ticketCode).trim();
        const sameTicket = (q: QueuedCheckIn) =>
          q.ticketCode === code && String(q.eventId ?? '') === String(eventId ?? '');
        // Same-device dedupe: already queued or already synced here.
        if (get().queue.some(sameTicket)) {
          return { status: 'duplicate' as const, message: 'Already queued on this device — not scanned twice.' };
        }
        if (get().history.some((h) => sameTicket(h) && h.status === 'synced')) {
          return { status: 'already-checked-in' as const, message: 'Already checked in on this device.' };
        }
        // Known checked-in from the synced ticket cache: warn, don't enqueue.
        let attendeeName: string | null = null;
        try {
          const cached = await offlineTicketStore.getTicketByCode(code);
          attendeeName = cached?.attendeeName ?? null;
          // Fraud-held (per last sync): never admit offline, never
          // queue — the server hold must be cleared by an admin first.
          if (cached?.fraudHeld) {
            return {
              status: 'failed' as const,
              kind: 'fraud',
              message: 'This ticket is blocked. Please contact support.',
            };
          }
          if (cached?.checkedInAt) {
            return {
              status: 'already-checked-in' as const,
              message: `Already checked in at ${cached.checkedInAt} (per last sync).`,
            };
          }
        } catch {
          // Cache unreadable — server conflict handling remains the guard.
        }
        const clockDrift = get().clockDriftOffset;
        const adjustedScannedAt = new Date(Date.now() + clockDrift).toISOString();

        const newScan: QueuedCheckIn = {
          id: generateId(),
          ticketCode: code,
          eventId: eventId ?? '',
          scannedAt: adjustedScannedAt,
          status: 'pending',
          retryCount: 0,
        };

        // Save to IndexedDB first for durability
        try {
          await indexedDbStore.saveCheckIn(newScan);
        } catch (err) {
          console.warn('Failed to persist scan to IndexedDB:', err);
        }

        // Add to queue state
        set((state) => ({
          queue: [...state.queue, newScan],
        }));

        if (!get().isOnline) {
          return {
            status: 'queued' as const,
            message: 'Cached - will sync when online — not admitted yet.',
          };
        }

        // Online: await the server verdict before reporting anything.
        // A scan is only "admitted" once the server confirms it; while
        // it is merely queued the holder must not be waved through.
        const deadline = Date.now() + 20000;
        for (;;) {
          const outcomes = await get().syncQueue();
          const outcome = outcomes[newScan.id];
          if (outcome?.status === 'synced') {
            return { status: 'admitted' as const, message: 'Admitted — check-in confirmed by server.', attendeeName, scannedAt: adjustedScannedAt };
          }
          if (outcome?.status === 'failed') {
            const verdict = checkInVerdict({ response: { data: { message: outcome.error } } });
            return {
              status: 'failed' as const,
              kind: verdict.kind,
              retryAfterSeconds: verdict.retryAfterSeconds,
              message: verdict.kind === 'failed'
                ? 'Check-in rejected by server — not admitted.'
                : verdict.message,
            };
          }
          // Another sync may have settled it, or it is still queued
          // (sync already running / network dropped mid-flight).
          const settled = get().history.find((h) => h.id === newScan.id);
          if (settled?.status === 'synced') {
            return { status: 'admitted' as const, message: 'Admitted — check-in confirmed by server.', attendeeName, scannedAt: adjustedScannedAt };
          }
          if (settled?.status === 'failed') {
            const verdict = checkInVerdict({ response: { data: { message: settled.error } } });
            return {
              status: 'failed' as const,
              kind: verdict.kind,
              retryAfterSeconds: verdict.retryAfterSeconds,
              message: verdict.kind === 'failed'
                ? 'Check-in rejected by server — not admitted.'
                : verdict.message,
            };
          }
          if (!get().isOnline || Date.now() >= deadline) {
            return {
              status: 'queued' as const,
              message: 'Cached - will sync when online — not admitted yet. Verify before admitting.',
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      },

      syncQueue: async () => {
        const outcomes: Record<string, SyncOutcome> = {};
        const { queue, isSyncing, isOnline } = get();
        if (isSyncing || queue.length === 0 || !isOnline) return outcomes;

        set({ isSyncing: true });

        // Sort itemsToProcess strictly in chronological sequence to avoid race conditions
        const itemsToProcess = [...queue].sort((a, b) => 
          new Date(a.scannedAt).getTime() - new Date(b.scannedAt).getTime()
        );

        for (const item of itemsToProcess) {
          // Update item status in store to syncing
          set((state) => ({
            queue: state.queue.map((q) =>
              q.id === item.id ? { ...q, status: 'syncing' as const } : q
            ),
          }));

          try {
            // Unified protocol: queue the check-in in the offline
            // inbox, then apply it. The server applies idempotently
            // per client_mutation_id and reports conflicts (already
            // checked in) instead of silently succeeding. (Direct
            // POST /api/venue/check-in remains supported server-side
            // for online scans with the same authorization.)
            const enqueued = await enqueueOfflineOperation({
              client_id: getDeviceToken(),
              op_type: 'check_in',
              entity_id: item.ticketCode,
              client_mutation_id: item.id,
              payload: {
                ticket_code: item.ticketCode,
                event_id: item.eventId,
                scanned_at: item.scannedAt,
              },
            });
            const applied = await applyDueOfflineOperations(50);
            // Attribute by client_mutation_id (fallback: inbox id), NOT
            // results[0] — apply-due processes the device's whole due
            // queue, so the first result may belong to an older scan.
            const result = applied.results.find(
              (r) => r.idempotency?.client_mutation_id === item.id || r.id === enqueued.id,
            );
            if (!result && enqueued.status !== 'applied') {
              // Not processed yet (e.g. >50 due ops ahead of it): keep it
              // pending for the next sync instead of falsely marking synced.
              set((state) => ({
                queue: state.queue.map((q) =>
                  q.id === item.id ? { ...q, status: 'pending' as const } : q
                ),
                isSyncing: false,
              }));
              return outcomes;
            }
            if (result && result.status === 'conflict') {
              throw Object.assign(new Error(result.error || 'Ticket already checked in'), {
                response: { data: { message: result.error || 'Ticket already checked in' } },
              });
            }
            if (result && result.status === 'failed') {
              throw Object.assign(new Error(result.error || 'Check-in failed'), {
                response: { data: { message: result.error || 'Check-in failed' } },
              });
            }

            // Delete from IndexedDB upon successful sync
            try {
              await indexedDbStore.deleteCheckIn(item.id);
            } catch (dbErr) {
              console.warn('Failed to delete from IndexedDB:', dbErr);
            }

            // If success, move to history and remove from queue
            const completedItem: QueuedCheckIn = {
              ...item,
              status: 'synced' as const,
            };

            outcomes[item.id] = { status: 'synced' };
            set((state) => ({
              queue: state.queue.filter((q) => q.id !== item.id),
              history: [completedItem, ...state.history].slice(0, 100), // keep last 100 scans in history
            }));
          } catch (err: any) {
            console.error(`Failed to sync check-in for ticket ${item.ticketCode}:`, err);
            
            const isNetworkError = !err.response || err.code === 'ERR_NETWORK';

            if (isNetworkError) {
              // Revert to pending, stop sync loop since network is likely down again
              set((state) => ({
                queue: state.queue.map((q) =>
                  q.id === item.id ? { ...q, status: 'pending' as const } : q
                ),
                isSyncing: false,
              }));
              return outcomes;
            } else {
              // Severe application error (e.g., ticket invalid, expired, already scanned)
              // Update status to 'failed' and keep in history/queue with error so staff can inspect
              const failedItem: QueuedCheckIn = {
                ...item,
                status: 'failed' as const,
                error: err.response?.data?.message || 'Invalid ticket or validation error',
              };

              // Delete from IndexedDB since we completed trying to sync (it is a logical failure)
              try {
                await indexedDbStore.deleteCheckIn(item.id);
              } catch (dbErr) {
                console.warn('Failed to delete from IndexedDB:', dbErr);
              }

              outcomes[item.id] = { status: 'failed', error: failedItem.error };
              set((state) => ({
                queue: state.queue.filter((q) => q.id !== item.id),
                history: [failedItem, ...state.history].slice(0, 100),
              }));
            }
          }
        }

        set({ isSyncing: false });
        return outcomes;
      },

      syncTickets: async () => {
        if (!get().isOnline) return;
        // Concurrent guard (auto online-event + manual refresh).
        if (syncTicketsInFlight) return syncTicketsInFlight;
        syncTicketsInFlight = (async () => {

        const previousSyncAt = get().lastSyncAt;
        set({ isSyncing: true, syncError: null });

        try {
          let cursor: string | null = null;
          let lastSyncedAt: string | null = previousSyncAt;
          let syncVersion = get().syncVersion;

          for (;;) {
            const payload = await syncOfflineTickets({ lastSyncAt: previousSyncAt, cursor });
            await offlineTicketStore.applySyncPayload(payload);
            lastSyncedAt = payload.lastSyncedAt;
            syncVersion = payload.syncVersion;
            set({
              clockDriftOffset: new Date(payload.serverTime).getTime() - Date.now(),
            });
            if (!payload.hasMore) break;
            cursor = payload.nextCursor;
          }

          set({ lastSyncAt: lastSyncedAt, syncVersion, isSyncing: false, isStale: false });
        } catch (err) {
          console.error('Failed to sync tickets:', err);
          const reason = (err as { response?: { data?: { reason?: string; message?: string } } })
            ?.response?.data;
          // Roll back to the previous known-good sync point so the next
          // attempt does not skip data.
          set({
            lastSyncAt: previousSyncAt,
            isSyncing: false,
            syncError:
              reason?.reason === 'offline_disabled'
                ? 'Offline sync is disabled for this device.'
                : (reason?.message ?? (err instanceof Error ? err.message : 'Sync failed')),
            isStale: await offlineTicketStore.isCacheStale().catch(() => true),
          });
        }
        })();
        try {
          await syncTicketsInFlight;
        } finally {
          syncTicketsInFlight = null;
        }
      },

      resetOfflineState: () => {
        set({
          queue: [],
          history: [],
          isSyncing: false,
          lastSyncAt: null,
          syncVersion: 0,
          syncError: null,
          isStale: true,
        });
        try {
          localStorage.removeItem('eventiq-offline-checkin-queue');
        } catch {
          // storage unavailable
        }
      },

      clearSyncedHistory: () => {
        set((state) => ({
          history: state.history.filter((h) => h.status !== 'synced'),
        }));
      },

      removeFailedScan: async (id) => {
        try {
          await indexedDbStore.deleteCheckIn(id);
        } catch (dbErr) {
          console.warn('Failed to delete from IndexedDB:', dbErr);
        }

        set((state) => ({
          history: state.history.filter((h) => h.id !== id),
        }));
      },
    }),
    {
      name: 'eventiq-offline-checkin-queue',
      // v2: queue/history no longer persisted to localStorage — they hold
      // plaintext ticket codes, defeating IndexedDB encryption. The queue
      // is durable in (encrypted) IndexedDB via loadOfflineQueue();
      // history is session-only display state.
      version: 2,
      migrate: (persisted: unknown) => {
        const state = (persisted ?? {}) as Record<string, unknown>;
        return { lastSyncAt: state.lastSyncAt ?? null, syncVersion: state.syncVersion ?? 0 };
      },
      partialize: (state) => ({
        lastSyncAt: state.lastSyncAt,
        syncVersion: state.syncVersion,
      }),
    }
  )
);

// Register global connection listeners to sync state
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    useOfflineSyncStore.getState().setOnlineStatus(true);
    useOfflineSyncStore.getState().syncTickets();
  });
  window.addEventListener('offline', () => {
    useOfflineSyncStore.getState().setOnlineStatus(false);
  });
}
