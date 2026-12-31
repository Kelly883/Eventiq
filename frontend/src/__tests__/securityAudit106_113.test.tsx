import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks for #110 (dashboard prefs) ---
const authState = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string } | null }));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user }),
}));
const prefsService = vi.hoisted(() => ({
  fetchDashboardPreferences: vi.fn(),
  updateDashboardPreferences: vi.fn(),
}));
vi.mock('../features/dashboard/services/dashboardService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...prefsService };
});

// --- mocks for #111 (offline queue) ---
const idb = vi.hoisted(() => ({
  saveCheckIn: vi.fn(),
  getAllCheckIns: vi.fn(async () => []),
  deleteCheckIn: vi.fn(async () => {}),
  clearAll: vi.fn(async () => {}),
}));
vi.mock('../features/offline/services/indexedDbStore', () => ({ indexedDbStore: idb }));
vi.mock('../mocks/browser', () => ({ worker: { start: vi.fn() } }));
vi.mock('../features/offline/services/offlineTicketStore', () => ({
  offlineTicketStore: { getTicketByCode: vi.fn(async () => null) },
}));

import { detectorOptions } from '../features/accessibility-localization/i18n/config';
import { allowedActivityStreamUrl } from '../features/dashboard/hooks/useDashboardMetrics';
// @ts-expect-error plain JS hook
import { useServerDashboardPreferences } from '../features/dashboard/hooks/useServerDashboardPreferences';
import { useDashboardPreferences } from '../features/dashboard/hooks/useDashboardPreferences';
import { useOfflineSyncStore } from '../features/offline/services/offlineSyncStore';
// @ts-expect-error plain JS module
import { isLocalMockHostname } from '../mocks/index.js';

describe('security audit findings 108-112', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authState.user = { id: 'user-1' };
  });

  it('108: language detector ignores querystring and never caches', () => {
    expect(detectorOptions.order).not.toContain('querystring');
    expect(detectorOptions.caches).toEqual([]);
  });

  it('109: activity SSE only allows same-origin URLs', () => {
    const origin = 'https://eventiq.example';
    expect(allowedActivityStreamUrl('/api/activity/stream', origin))
      .toBe('https://eventiq.example/api/activity/stream');
    expect(allowedActivityStreamUrl('https://eventiq.example/stream', origin))
      .toBe('https://eventiq.example/stream');
    expect(allowedActivityStreamUrl('https://evil.example/stream', origin)).toBeNull();
    expect(allowedActivityStreamUrl('//evil.example/stream', origin)).toBeNull();
    expect(allowedActivityStreamUrl(undefined, origin)).toBeNull();
  });

  it('112: mock layer hostname gate is localhost-only', () => {
    expect(isLocalMockHostname('localhost')).toBe(true);
    expect(isLocalMockHostname('127.0.0.1')).toBe(true);
    expect(isLocalMockHostname('eventiq.example')).toBe(false);
    expect(isLocalMockHostname('localhost.evil.example')).toBe(false);
    expect(isLocalMockHostname('')).toBe(false);
  });

  it('111: scan is not reported queued when IndexedDB persistence fails', async () => {
    idb.saveCheckIn.mockRejectedValue(new Error('idb unavailable'));
    useOfflineSyncStore.setState({ queue: [], history: [], isOnline: false });
    const result = await useOfflineSyncStore.getState().enqueueScan('TCK-111', 7);
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/not queued and not admitted/i);
    expect(useOfflineSyncStore.getState().queue).toHaveLength(0);
  });

  it('110: in-place account switch resets prefs and drops stale saves', async () => {
    vi.useFakeTimers();
    try {
      prefsService.fetchDashboardPreferences.mockResolvedValue({
        preferences: { expandedEventId: 42, showActivityFeed: false },
      });
      prefsService.updateDashboardPreferences.mockResolvedValue({});
      useDashboardPreferences.getState().resetStore();

      const { rerender } = renderHook(() => useServerDashboardPreferences());
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await Promise.resolve(); });
      expect(useDashboardPreferences.getState().expandedEventId).toBe(42);

      // User 1 changes a preference; save is debounced 1s.
      act(() => { useDashboardPreferences.getState().toggleAutoRefresh(); });

      // Account switches in place before the debounce fires.
      authState.user = { id: 'user-2' };
      prefsService.fetchDashboardPreferences.mockResolvedValue({
        preferences: { expandedEventId: 7 },
      });
      rerender();
      // Previous organizer's prefs are not shown to the next user.
      expect(useDashboardPreferences.getState().expandedEventId).not.toBe(42);

      await act(async () => { vi.advanceTimersByTime(2000); });
      await act(async () => { await Promise.resolve(); });
      // The stale debounced save never wrote user-1 prefs under user-2.
      expect(prefsService.updateDashboardPreferences).not.toHaveBeenCalled();
      expect(useDashboardPreferences.getState().expandedEventId).toBe(7);
    } finally {
      vi.useRealTimers();
    }
  });
});
