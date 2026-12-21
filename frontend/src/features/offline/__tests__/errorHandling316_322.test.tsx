import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const enqueueOp = vi.hoisted(() => vi.fn());
const applyDue = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn() }, showToast: vi.fn() }));
vi.mock('../services/indexedDbStore', () => ({
  indexedDbStore: {
    saveCheckIn: vi.fn().mockResolvedValue(undefined),
    deleteCheckIn: vi.fn().mockResolvedValue(undefined),
    getAllCheckIns: vi.fn().mockResolvedValue([]),
    clearAll: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../services/offlineTicketStore', () => ({
  offlineTicketStore: {
    getTicketByCode: vi.fn().mockResolvedValue(undefined),
    applySyncPayload: vi.fn().mockResolvedValue(undefined),
    isCacheStale: vi.fn().mockResolvedValue(true),
  },
}));
vi.mock('../services/offlineSyncClient', () => ({
  enqueueOfflineOperation: (...a: unknown[]) => enqueueOp(...a),
  applyDueOfflineOperations: (...a: unknown[]) => applyDue(...a),
  syncOfflineTickets: vi.fn(),
}));
vi.mock('../services/deviceToken', () => ({
  getDeviceToken: () => 'device-token',
  getDeviceSecret: () => 'secret',
}));

import { useOfflineSyncStore } from '../services/offlineSyncStore';
import { SyncConflictDialog } from '../components/SyncConflictDialog';
import {
  isTransientSyncError, syncBackoffDelayMs, withSyncRetry,
} from '../services/syncRetry';

const queued = (id: string) => ({
  id, ticketCode: `TCK-${id}`, eventId: 7,
  scannedAt: '2026-12-21T10:00:00.000Z', status: 'pending' as const, retryCount: 0,
});

describe('PRD 316 sync conflict dialog + store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOfflineSyncStore.setState({
      queue: [], history: [], conflicts: [], isOnline: true, isSyncing: false,
      syncRetryAttempt: 0, nextSyncRetryAt: null,
    });
  });
  afterEach(() => vi.useRealTimers());

  it('duplicate conflict queues a dialog; Continue anyway flags locally, server untouched', async () => {
    useOfflineSyncStore.setState({ queue: [queued('a')] });
    enqueueOp.mockResolvedValue({ id: 1, status: 'queued' });
    applyDue.mockResolvedValue({
      results: [{
        id: 1, status: 'conflict', error: 'Ticket already checked in.',
        idempotency: { client_mutation_id: 'a' },
        server_state: { reason: 'duplicate', checkedInAt: '2026-12-21T09:55:00.000Z' },
      }],
    });
    const outcomes = await useOfflineSyncStore.getState().syncQueue();
    expect(outcomes.a.status).toBe('conflict');
    const conflict = useOfflineSyncStore.getState().conflicts[0];
    expect(conflict.canContinueAnyway).toBe(true);
    expect(useOfflineSyncStore.getState().queue).toHaveLength(0);

    const onContinue = vi.fn((id: string) => useOfflineSyncStore.getState().resolveConflict(id, 'continue'));
    const onCancel = vi.fn();
    render(<SyncConflictDialog conflict={conflict} onContinue={onContinue} onCancel={onCancel} />);
    expect(screen.getByText(/already checked in at/)).toBeInTheDocument();
    expect(screen.getByText(/does not change the server record/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue anyway' }));
    expect(onContinue).toHaveBeenCalledWith('a');
    const state = useOfflineSyncStore.getState();
    expect(state.conflicts).toHaveLength(0);
    expect(state.history[0].flaggedOverride).toBe(true);
    expect(state.history[0].error).toMatch(/flagged for organizer review/);
    // No second server call was made to force the check-in.
    expect(enqueueOp).toHaveBeenCalledTimes(1);
  });

  it('cancel keeps the rejection; void conflict offers no override', async () => {
    useOfflineSyncStore.setState({ queue: [queued('b')] });
    enqueueOp.mockResolvedValue({ id: 2, status: 'queued' });
    applyDue.mockResolvedValue({
      results: [{
        id: 2, status: 'conflict', error: 'Ticket is void.',
        idempotency: { client_mutation_id: 'b' },
        server_state: { reason: 'invalid_status' },
      }],
    });
    await useOfflineSyncStore.getState().syncQueue();
    const conflict = useOfflineSyncStore.getState().conflicts[0];
    expect(conflict.canContinueAnyway).toBe(false);
    render(
      <SyncConflictDialog
        conflict={conflict}
        onContinue={(id) => useOfflineSyncStore.getState().resolveConflict(id, 'continue')}
        onCancel={(id) => useOfflineSyncStore.getState().resolveConflict(id, 'cancel')}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Continue anyway' })).not.toBeInTheDocument();
    expect(screen.getByText(/cannot be overridden/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    const state = useOfflineSyncStore.getState();
    expect(state.history[0].flaggedOverride).toBe(false);
    expect(state.history[0].error).toMatch(/void/);
    // Even a direct continue call cannot override a void conflict.
    useOfflineSyncStore.setState({ conflicts: [conflict], history: [] });
    useOfflineSyncStore.getState().resolveConflict('b', 'continue');
    expect(useOfflineSyncStore.getState().history[0].flaggedOverride).toBe(false);
  });
});

describe('PRD 322 transient auto-retry with backoff', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('classifies transient vs permanent', () => {
    expect(isTransientSyncError(new Error('Network Error'))).toBe(true);
    expect(isTransientSyncError({ response: { status: 503 } })).toBe(true);
    expect(isTransientSyncError({ response: { status: 429 } })).toBe(true);
    expect(isTransientSyncError({ response: { status: 401 } })).toBe(false);
    expect(isTransientSyncError({ response: { status: 403, data: { reason: 'offline_disabled' } } })).toBe(false);
    const quota = new Error('quota'); quota.name = 'QuotaExceededError';
    expect(isTransientSyncError(quota)).toBe(false);
  });

  it('backoff is exponential, capped, jittered; 429 honours Retry-After', () => {
    const noJitter = () => 0;
    expect(syncBackoffDelayMs(0, null, { random: noJitter })).toBe(1000);
    expect(syncBackoffDelayMs(1, null, { random: noJitter })).toBe(2000);
    expect(syncBackoffDelayMs(2, null, { random: noJitter })).toBe(4000);
    expect(syncBackoffDelayMs(10, null, { random: noJitter })).toBe(30_000);
    expect(syncBackoffDelayMs(0, null, { random: () => 0.5 })).toBe(1500);
    expect(syncBackoffDelayMs(0, { response: { status: 429, headers: { 'retry-after': '7' } } }))
      .toBe(7000);
  });

  it('withSyncRetry retries transient, stops on permanent, caps attempts', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const flaky = vi.fn()
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue('ok');
    await expect(withSyncRetry(flaky, { sleep, random: () => 0 })).resolves.toBe('ok');
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);

    const permanent = vi.fn().mockRejectedValue({ response: { status: 403 } });
    await expect(withSyncRetry(permanent, { sleep })).rejects.toBeTruthy();
    expect(permanent).toHaveBeenCalledTimes(1);

    const alwaysDown = vi.fn().mockRejectedValue(new Error('Network Error'));
    await expect(withSyncRetry(alwaysDown, { sleep, random: () => 0 })).rejects.toThrow();
    expect(alwaysDown).toHaveBeenCalledTimes(4); // initial + 3 retries
  });

  it('queue sync schedules an auto-retry after a network failure and recovers', async () => {
    vi.useFakeTimers();
    useOfflineSyncStore.setState({
      queue: [queued('c')], history: [], conflicts: [], isOnline: true,
      isSyncing: false, syncRetryAttempt: 0, nextSyncRetryAt: null,
    });
    enqueueOp.mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue({ id: 3, status: 'queued' });
    applyDue.mockResolvedValue({
      results: [{ id: 3, status: 'applied', idempotency: { client_mutation_id: 'c' } }],
    });
    await useOfflineSyncStore.getState().syncQueue();
    let state = useOfflineSyncStore.getState();
    expect(state.queue).toHaveLength(1); // kept, not dropped
    expect(state.queue[0].retryCount).toBe(1);
    expect(state.nextSyncRetryAt).not.toBeNull();
    expect(state.syncRetryAttempt).toBe(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    state = useOfflineSyncStore.getState();
    expect(state.queue).toHaveLength(0);
    expect(state.history[0].status).toBe('synced');
    expect(state.syncRetryAttempt).toBe(0);
    expect(state.nextSyncRetryAt).toBeNull();
  });
});
