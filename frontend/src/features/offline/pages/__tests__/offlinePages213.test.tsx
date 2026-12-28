import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../../hooks/useOfflineSync', () => ({ useOfflineSync: () => state.current }));
vi.mock('../../services/deviceToken', () => ({ getDeviceSecret: () => null, getDeviceToken: () => 'tok', storeDeviceSecret: vi.fn() }));
// @ts-ignore JSX pages
import OfflineSyncSettingsPage from '../OfflineSyncSettingsPage';
// @ts-ignore
import OfflineTicketsPage from '../OfflineTicketsPage';

const setOnline = (value: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', { value, configurable: true });
};

describe('step 213 offline pages', () => {
  afterEach(() => setOnline(true));
  it('settings page: sync now, this-device toggle, cached link', () => {
    state.current = { tickets: [{ id: 't1' }], lastSyncedAt: null, isSyncing: false, syncError: null, sync: vi.fn() };
    render(<MemoryRouter><OfflineSyncSettingsPage /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Offline Tickets & Devices' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Offline mode for this device' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync Now' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View cached tickets \(1\)/ })).toHaveAttribute('href', '/offline-tickets');
  });
  it('tickets page groups by event with QR and freshness banner', () => {
    setOnline(false);
    state.current = {
      tickets: [{ id: 't1', eventId: 'e1', ticketTierId: 'tier1', orderNumber: 'ORD-1', qrCodeData: 'QRDATA', status: 'valid' }],
      events: [{ id: 'e1', name: 'Lagos Live', startDate: '2026-12-25T18:00:00Z' }],
      tiers: [{ id: 'tier1', name: 'VIP' }],
      lastSyncedAt: new Date().toISOString(),
    };
    render(<MemoryRouter><OfflineTicketsPage /></MemoryRouter>);
    expect(screen.getAllByRole('heading', { name: /Lagos Live/ }).length).toBeGreaterThan(0);
    expect(screen.getByText(/cached data/)).toBeInTheDocument();
    expect(screen.getByText('VIP')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QR code for Lagos Live' })).toBeInTheDocument();
  });
  it('empty cached state points to sync settings', () => {
    setOnline(false);
    state.current = { tickets: [], events: [], tiers: [], lastSyncedAt: null };
    render(<MemoryRouter><OfflineTicketsPage /></MemoryRouter>);
    expect(screen.getByText(/No tickets are cached/)).toBeInTheDocument();
  });
});
