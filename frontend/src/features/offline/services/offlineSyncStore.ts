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
import { isTransientSyncError, syncBackoffDelayMs, withSyncRetry, SYNC_MAX_RETRIES } from './syncRetry';

export interface QueuedCheckIn {
  id: string; // client-side generated UUID or timestamp
  ticketCode: string;
  eventId: number | string;
  scannedAt: string;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  error?: string;
  retryCount: number;
  /** PRD 316: staff chose Continue anyway on a duplicate conflict.
   * Local flag only — the server check-in record is unchanged. */
  flaggedOverride?: boolean;
}

/**
 * PRD 316: a queued scan the server rejected as a conflict (already
 * checked in / void / fraud / not found). Server wins — conflicts are
 * terminal server-side and there is no force-override endpoint, so
 * Continue anyway never rewrites the server record; for a duplicate
 * it only records a flagged local acknowledgement for organizer
 * review. Void/fraud conflicts cannot be overridden at all.
 */
export interface SyncConflict {
  id: string;
  ticketCode: string;
  eventId: number | string;
  scannedAt: string;
  message: string;
  /** Server reason (duplicate/invalid_status/...) when supplied. */
  reason?: string | null;
  serverCheckedInAt?: string | null;
  canContinueAnyway: boolean;
}

export interface EnqueueScanResult {
  /**
   * admitted: server confirmed the check-in (online verdict).
   * failed: server rejected it (invalid/held/already used...) — NOT admitted.
   * queued: stored locally, no server verdict yet — NOT admitted.
   */
  status: 'admitted' | 'failed' | 'queued' | 'duplicate' | 'already-checked-in' | 'conflict';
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
  status: 'synced' | 'failed' | 'conflict';
  error?: string;
}

interface OfflineCheckInStoreState {
  queue: QueuedCheckIn[];
  history: QueuedCheckIn[];
  conflicts: SyncConflict[];
  /** PRD 322: scheduled auto-retry of the queue (epoch ms) + attempt. */
  nextSyncRetryAt: number | null;
  syncRetryAttempt: number;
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
  resolveConflict: (id: string, decision: 'continue' | 'cancel') => void;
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

// Audit #90 residual: purge generation. resetOfflineState empties
// queue/history (ticket codes) in memory, but an in-flight
// syncQueue/syncTickets completing afterwards re-added them (and
// re-cached synced tickets). Reset bumps the generation and aborts
// the ticket sync; stale completions drop their writes.
let purgeGeneration = 0;
let syncTicketsAbort: AbortController | null = null;

// PRD 322: queue auto-retry timer. One timer at a time; cleared on
// success, manual/online sync, and reset. Attempts cap at
// SYNC_MAX_RETRIES, after which the queue waits for reconnect/manual.
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;
function cancelScheduledSyncRetry(): void {
  if (syncRetryTimer) clearTimeout(syncRetryTimer);
  syncRetryTimer = null;
}

export const useOfflineSyncStore = create<OfflineCheckInStoreState>()(
  persist(
    (set, get) => ({
      queue: [],
      history: [],
      conflicts: [],
      nextSyncRetryAt: null,
      syncRetryAttempt: 0,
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
          cancelScheduledSyncRetry();
          set({ nextSyncRetryAt: null, syncRetryAttempt: 0 });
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

        // Save to IndexedDB first for durability. If persistence
        // fails the scan is NOT queued: reporting 'Cached - will
        // sync when online' for a memory-only record that vanishes
        // on reload/crash would let staff rely on a check-in that
        // does not exist. Fail closed and say so explicitly.
        try {
          await indexedDbStore.saveCheckIn(newScan);
        } catch (err) {
          console.warn('Failed to persist scan to IndexedDB:', err);
          return {
            status: 'failed' as const,
            kind: 'persistence',
            message: 'Could not save this scan on the device — not queued and not admitted. Keep the holder here and scan again.',
          };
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
          if (outcome?.status === 'conflict') {
            // PRD 316: dialog (mounted from store conflicts) asks
            // Continue anyway / Cancel. Not admitted unless staff
            // explicitly continue, and even then only as a flagged
            // local acknowledgement — server record stands.
            return {
              status: 'conflict' as const,
              kind: 'already-checked-in',
              message: outcome.error || 'This ticket was already checked in. Continue anyway?',
            };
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
        const generation = purgeGeneration;
        const { queue, isSyncing, isOnline } = get();
        if (isSyncing || queue.length === 0 || !isOnline) return outcomes;

        set({ isSyncing: true });

        // Sort itemsToProcess strictly in chronological sequence to avoid race conditions
        const itemsToProcess = [...queue].sort((a, b) => 
          new Date(a.scannedAt).getTime() - new Date(b.scannedAt).getTime()
        );

        for (const item of itemsToProcess) {
          if (generation !== purgeGeneration) return outcomes; // purged mid-sync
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
            if (generation !== purgeGeneration) return outcomes; // purged: don't re-add codes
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
              // PRD 316: surface a Continue-anyway dialog per conflict
              // instead of silently failing the scan. The server
              // record is terminal (server wins); only a duplicate
              // may be continued, and only as a flagged local ack.
              const serverState = (result as { server_state?: { reason?: string; checkedInAt?: string } }).server_state;
              const message = result.error || 'Ticket already checked in';
              const reason = serverState?.reason ?? null;
              const canContinueAnyway = reason === 'duplicate' || /already checked in/i.test(message);
              try {
                await indexedDbStore.deleteCheckIn(item.id);
              } catch (dbErr) {
                console.warn('Failed to delete from IndexedDB:', dbErr);
              }
              outcomes[item.id] = { status: 'conflict', error: message };
              set((state) => ({
                queue: state.queue.filter((q) => q.id !== item.id),
                conflicts: state.conflicts.some((c) => c.id === item.id)
                  ? state.conflicts
                  : [...state.conflicts, {
                      id: item.id,
                      ticketCode: item.ticketCode,
                      eventId: item.eventId,
                      scannedAt: item.scannedAt,
                      message,
                      reason,
                      serverCheckedInAt: serverState?.checkedInAt ?? null,
                      canContinueAnyway,
                    }],
              }));
              continue;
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
            if (generation !== purgeGeneration) return outcomes; // purged mid-sync
            // Audit #91: the ticket code is a bearer credential —
            // never write it (or the raw error, which can echo it)
            // to the console/log pipeline. Scan id + status only.
            console.error('Failed to sync check-in', {
              scanId: item.id,
              status: err?.response?.status ?? null,
              code: typeof err?.code === 'string' ? err.code : null,
            });
            
            const isNetworkError = !err.response || err.code === 'ERR_NETWORK';

            if (isNetworkError || isTransientSyncError(err)) {
              // PRD 322: keep the queue and auto-retry transient
              // failures with exponential backoff + jitter (capped
              // attempts). The online listener also re-triggers sync
              // immediately on reconnect, superseding the timer.
              const attempt = get().syncRetryAttempt;
              const willRetry = attempt < SYNC_MAX_RETRIES && get().isOnline;
              const delay = willRetry ? syncBackoffDelayMs(attempt, err) : null;
              set((state) => ({
                queue: state.queue.map((q) =>
                  q.id === item.id
                    ? { ...q, status: 'pending' as const, retryCount: (q.retryCount ?? 0) + 1 }
                    : q
                ),
                isSyncing: false,
                syncRetryAttempt: willRetry ? attempt + 1 : attempt,
                nextSyncRetryAt: delay !== null ? Date.now() + delay : null,
              }));
              if (delay !== null) {
                cancelScheduledSyncRetry();
                syncRetryTimer = setTimeout(() => {
                  syncRetryTimer = null;
                  set({ nextSyncRetryAt: null });
                  if (get().isOnline) void get().syncQueue();
                }, delay);
              }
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

        cancelScheduledSyncRetry();
        set({ isSyncing: false, syncRetryAttempt: 0, nextSyncRetryAt: null });
        return outcomes;
      },

      resolveConflict: (id, decision) => {
        const conflict = get().conflicts.find((c) => c.id === id);
        if (!conflict) return;
        // Continue anyway is only honoured for duplicates; a void /
        // fraud / not-found conflict can never be overridden locally.
        const continued = decision === 'continue' && conflict.canContinueAnyway;
        const entry: QueuedCheckIn = {
          id: conflict.id,
          ticketCode: conflict.ticketCode,
          eventId: conflict.eventId,
          scannedAt: conflict.scannedAt,
          status: 'failed',
          retryCount: 0,
          flaggedOverride: continued,
          error: continued
            ? 'Staff continued anyway after duplicate check-in — flagged for organizer review. Server check-in record unchanged.'
            : conflict.message,
        };
        set((state) => ({
          conflicts: state.conflicts.filter((c) => c.id !== id),
          history: [entry, ...state.history].slice(0, 100),
        }));
      },

      syncTickets: async () => {
        if (!get().isOnline) return;
        // Concurrent guard (auto online-event + manual refresh).
        if (syncTicketsInFlight) return syncTicketsInFlight;
        const generation = purgeGeneration;
        const controller = new AbortController();
        syncTicketsAbort = controller;
        syncTicketsInFlight = (async () => {

        const previousSyncAt = get().lastSyncAt;
        set({ isSyncing: true, syncError: null });

        try {
          // PRD 322: transient failures auto-retry with backoff.
          // Restarting paging from previousSyncAt is safe: upserts are
          // idempotent and lastSyncAt only advances on the final page.
          const { lastSyncedAt, syncVersion } = await withSyncRetry(async () => {
            let cursor: string | null = null;
            let syncedAt: string | null = previousSyncAt;
            let version = get().syncVersion;
            for (;;) {
              const payload = await syncOfflineTickets({ lastSyncAt: previousSyncAt, cursor, signal: controller.signal });
              if (generation !== purgeGeneration) throw Object.assign(new Error('Offline data purged'), { name: 'AbortError' });
              await offlineTicketStore.applySyncPayload(payload);
              syncedAt = payload.lastSyncedAt;
              version = payload.syncVersion;
              set({
                clockDriftOffset: new Date(payload.serverTime).getTime() - Date.now(),
              });
              if (!payload.hasMore) break;
              cursor = payload.nextCursor;
            }
            return { lastSyncedAt: syncedAt, syncVersion: version };
          }, { shouldContinue: () => get().isOnline && generation === purgeGeneration });

          if (generation === purgeGeneration) {
            set({ lastSyncAt: lastSyncedAt, syncVersion, isSyncing: false, isStale: false });
          }
        } catch (err) {
          if (generation !== purgeGeneration) return; // purged: stay reset
          console.error('Failed to sync tickets:', err);
          const reason = (err as { response?: { data?: { reason?: string; message?: string } } })
            ?.response?.data;
          // Roll back to the previous known-good sync point so the next
          // attempt does not skip data.
          set({
            lastSyncAt: previousSyncAt,
            isSyncing: false,
            // PRD 322: plain language only — raw server/network text
            // never reaches the UI.
            syncError:
              reason?.reason === 'offline_disabled'
                ? 'Offline sync is disabled for this device.'
                : 'Sync failed. Check your connection and try again.',
            isStale: await offlineTicketStore.isCacheStale().catch(() => true),
          });
        }
        })();
        try {
          await syncTicketsInFlight;
        } finally {
          syncTicketsInFlight = null;
          if (syncTicketsAbort === controller) syncTicketsAbort = null;
        }
      },

      resetOfflineState: () => {
        purgeGeneration += 1;
        syncTicketsAbort?.abort();
        cancelScheduledSyncRetry();
        set({
          queue: [],
          history: [],
          conflicts: [],
          nextSyncRetryAt: null,
          syncRetryAttempt: 0,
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
