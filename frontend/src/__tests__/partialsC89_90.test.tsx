import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Partial-fix residuals: audit #89 (browse page bypassed the fixed
 * discovery hook and re-fetched every loaded page) and #90 (offline
 * toggle purge left in-memory QR tickets on screen).
 */

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  clearToasts: vi.fn(),
  refreshCsrf: vi.fn(async () => {}),
}));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, loading: false }),
}));

const offlineMocks = vi.hoisted(() => ({
  getTickets: vi.fn(async () => [
    { id: 't1', eventId: 'e1', status: 'valid', qrCodeData: 'QR-SECRET' },
  ]),
  getEvents: vi.fn(async () => []),
  getTiers: vi.fn(async () => []),
  getMetadata: vi.fn(async () => null),
  isCacheStale: vi.fn(async () => false),
  getCorruptionReport: vi.fn(() => null),
  clearCorruptionReport: vi.fn(),
  applySyncPayload: vi.fn(async () => {}),
  clearAllStores: vi.fn(async () => {}),
  syncOfflineTickets: vi.fn(),
}));
vi.mock('../features/offline/services/offlineTicketStore', () => ({
  offlineTicketStore: offlineMocks,
}));
vi.mock('../features/offline/services/deviceToken', () => ({
  getDeviceSecret: () => null,
  getDeviceToken: () => 'tok',
  storeDeviceSecret: vi.fn(),
  clearStoredDeviceToken: vi.fn(async () => {}),
}));
vi.mock('../features/offline/services/offlineSyncClient', () => ({
  syncOfflineTickets: offlineMocks.syncOfflineTickets,
  registerOfflineDevice: vi.fn(async () => ({})),
}));

import { api } from '../lib/api';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../features/events/pages/EventBrowsePage';
import { useOfflineSync } from '../features/offline/hooks/useOfflineSync';
import { OFFLINE_PURGED_EVENT } from '../features/offline/services/clearOfflineData';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const eventPages = () =>
  mockedApi.get.mock.calls
    .filter(([url]) => url === '/events')
    .map(([, config]) => config?.params?.page);

describe('#89 browse poll refreshes only the first loaded page', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('after loading page 2, one 30s tick makes exactly one request (page 1)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockedApi.get.mockImplementation((url: string, config?: any) => {
      if (url === '/events') {
        const page = config?.params?.page ?? 1;
        return Promise.resolve({
          data: {
            data: [{ id: page * 100 + 1, title: `Event p${page}`, status: 'published' }],
            meta: { current_page: page, last_page: 5, per_page: 12, total: 55 },
          },
        });
      }
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      if (url === '/events/public/filters') {
        return Promise.resolve({ data: { data: { categories: [] } } });
      }
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/events']}>
        <EventBrowsePage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(eventPages()).toEqual([1]));

    const loadMore = await screen.findByRole('button', { name: /Load more events/ });
    fireEvent.click(loadMore);
    await waitFor(() => expect(eventPages()).toEqual([1, 2]));

    await act(async () => { vi.advanceTimersByTime(30000); });
    await act(async () => { await Promise.resolve(); });
    // Exactly one refresh request, for the first loaded page only —
    // not one per retained page.
    expect(eventPages()).toEqual([1, 2, 1]);
  });

  it('browse source caps retained pages at the discovery bound', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/features/events/pages/EventBrowsePage.jsx'), 'utf8',
    );
    expect(source).toContain('MAX_RETAINED_PAGES = MAX_DISCOVERY_PAGES');
    expect(source).toContain('refreshInFlightRef');
    expect(source).not.toContain('REFRESH_CONCURRENCY');
    expect(source).not.toContain('pagesToRefresh');
  });
});

describe('#90 purge drops in-memory offline tickets', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('hook state empties immediately on the purge event', async () => {
    const { result } = renderHook(() => useOfflineSync());
    await waitFor(() => expect(result.current.tickets).toHaveLength(1));
    expect(result.current.tickets[0].qrCodeData).toBe('QR-SECRET');

    act(() => { window.dispatchEvent(new CustomEvent(OFFLINE_PURGED_EVENT)); });
    expect(result.current.tickets).toEqual([]);
    expect(result.current.events).toEqual([]);
    expect(result.current.lastSyncedAt).toBeNull();
  });

  it('an in-flight sync completing after purge does not re-cache', async () => {
    let resolveSync: (v: unknown) => void = () => {};
    offlineMocks.syncOfflineTickets.mockImplementation(
      () => new Promise((resolve) => { resolveSync = resolve; }),
    );
    const { result } = renderHook(() => useOfflineSync());
    await waitFor(() => expect(result.current.tickets).toHaveLength(1));

    let syncPromise: Promise<boolean> = Promise.resolve(false);
    act(() => { syncPromise = result.current.sync(); });
    await waitFor(() => expect(offlineMocks.syncOfflineTickets).toHaveBeenCalled());
    act(() => { window.dispatchEvent(new CustomEvent(OFFLINE_PURGED_EVENT)); });
    expect(result.current.tickets).toEqual([]);

    await act(async () => {
      resolveSync({
        tickets: [{ id: 't2', qrCodeData: 'QR-NEW' }],
        events: [], tiers: [], deletedTicketIds: [],
        serverTime: new Date().toISOString(), syncVersion: 2,
        lastSyncedAt: new Date().toISOString(), hasMore: false, nextCursor: null,
      });
      await syncPromise;
    });
    expect(offlineMocks.applySyncPayload).not.toHaveBeenCalled();
    expect(result.current.tickets).toEqual([]);
  });

  it('clearOfflineTicketData broadcasts the purge event', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/features/offline/services/clearOfflineData.ts'), 'utf8',
    );
    expect(source).toContain('window.dispatchEvent(new CustomEvent(OFFLINE_PURGED_EVENT))');
    const hook = readFileSync(
      join(process.cwd(), 'src/features/offline/hooks/useOfflineSync.ts'), 'utf8',
    );
    expect(hook).toContain('addEventListener(OFFLINE_PURGED_EVENT');
  });
});
