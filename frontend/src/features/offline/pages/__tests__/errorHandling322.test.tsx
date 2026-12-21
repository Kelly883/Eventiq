import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../../hooks/useOfflineSync', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, useOfflineSync: () => state.current };
});
vi.mock('../../services/deviceToken', () => ({
  getDeviceSecret: () => null, getDeviceToken: () => 'tok', storeDeviceSecret: vi.fn(),
}));

// @ts-ignore JSX pages
import OfflineTicketsPage from '../OfflineTicketsPage';
import { offlineSyncErrorMessage } from '../../hooks/useOfflineSync';
import { OfflineSyncStatus } from '../../components/OfflineSyncStatus';

const err = (status: number, message = 'raw') => ({ response: { status, data: { message } } });

describe('PRD 322 offline sync error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mapping: network/401/429/500/quota/disabled plain', () => {
    expect(offlineSyncErrorMessage(new Error('Network Error'))).toMatch(/Check your connection and try again\./);
    expect(offlineSyncErrorMessage(err(401))).toMatch(/session expired|log in/i);
    expect(offlineSyncErrorMessage(err(429))).toMatch(/syncing too frequently\. Please wait a few minutes/);
    expect(offlineSyncErrorMessage(err(500, 'SQLSTATE'))).toMatch(/Something went wrong\. Please try again later\./);
    expect(offlineSyncErrorMessage(err(500, 'SQLSTATE'))).not.toMatch(/SQLSTATE/);
    const quota = new Error('quota'); quota.name = 'QuotaExceededError';
    expect(offlineSyncErrorMessage(quota)).toMatch(/Not enough storage to cache tickets\. Please clear some data\./);
    expect(offlineSyncErrorMessage({ response: { status: 403, data: { reason: 'offline_disabled' } } }))
      .toMatch(/Offline sync is disabled for this device\./);
  });

  it('tickets page: >7 day stale banner with Sync Now; empty state wording', () => {
    // Cached tickets render offline; online the page links to live tickets.
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    state.current = {
      tickets: [{ id: 't1', eventId: 'e1', status: 'valid' }],
      events: [{ id: 'e1', name: 'Gala' }], tiers: [],
      lastSyncedAt: new Date(Date.now() - 8 * 86400000).toISOString(), isStale: true,
    };
    const { unmount } = render(<MemoryRouter><OfflineTicketsPage /></MemoryRouter>);
    expect(screen.getByText(/This data is outdated\. Sync for the latest tickets\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sync Now' })).toBeInTheDocument();
    unmount();
    state.current = { tickets: [], events: [], tiers: [], lastSyncedAt: null, isStale: true };
    render(<MemoryRouter><OfflineTicketsPage /></MemoryRouter>);
    expect(screen.getByText(/No offline tickets available\. Please sync first\./)).toBeInTheDocument();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  it('sync status: error keeps last-synced visible, dismissible, support link on server error', () => {
    const onDismiss = vi.fn();
    render(
      <MemoryRouter>
        <OfflineSyncStatus
          lastSyncedAt={new Date().toISOString()}
          syncError="Something went wrong. Please try again later."
          onSync={vi.fn()} onDismissError={onDismiss}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Last synced/)).toBeInTheDocument();
    expect(screen.getByText(/Something went wrong/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Contact Support/i })).toHaveAttribute('href', '/contact');
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }));
    expect(onDismiss).toHaveBeenCalled();
  });
});
