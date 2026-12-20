import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../../lib/api', () => ({ api: { patch: vi.fn(), post: vi.fn(), get: vi.fn() } }));
import { api } from '../../../../lib/api';
import { OfflineTicketCard } from '../OfflineTicketCard';
import { DeviceOfflineToggle } from '../DeviceOfflineToggle';
import { OfflineSyncStatus } from '../OfflineSyncStatus';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const ticket = {
  id: 't1', ticket_code: 'TKT-9', event_id: '9', updated_at: null, eventId: '9',
  ticketTierId: 'vip', qrCodeData: 'qr-payload-123', orderId: 'o1', orderNumber: 'ORD-42',
  orderDate: null, attendeeName: 'Ada', status: 'valid', refundStatus: null, checkedInAt: null,
  qrCodeExpiresAt: null, qrCodeScannedCount: 0, lastQrScanAt: null, pricePaid: '5000',
  currency: 'NGN', paymentStatus: 'paid', barcodeType: 'qr' as const,
  updatedAt: new Date(Date.now() - 5 * 60000).toISOString(), validUntil: null,
};
const event = {
  id: '9', name: 'Lagos Live', startDate: '2026-12-25T19:00:00Z', endDate: null, timezone: null,
  venueName: 'Eko Hall', venueAddress: null, latitude: null, longitude: null,
  organizerName: null, imageUrl: null, status: 'published', currency: 'NGN',
  checkInOpensAt: null, checkInClosesAt: null, updatedAt: null,
};
const tier = { id: 'vip', eventId: '9', name: 'VIP', price: '5000', currency: 'NGN', updatedAt: null };

describe('185 offline components', () => {
  beforeEach(() => vi.clearAllMocks());

  it('ticket card fields, QR, synced badge, responsive classes, refresh', () => {
    const onRefresh = vi.fn();
    const { container } = render(<OfflineTicketCard ticket={ticket} event={event} tier={tier} onRefresh={onRefresh} />);
    expect(screen.getByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText('VIP')).toBeInTheDocument();
    expect(screen.getByText('ORD-42')).toBeInTheDocument();
    expect(screen.getByText(/Synced 5 minutes ago/)).toBeInTheDocument();
    expect(container.querySelector('article')).toHaveClass('flex-col');
    expect(container.querySelector('article')).toHaveClass('md:flex-row');
    expect(container.querySelector('svg')).toHaveClass('h-28');
    expect(container.querySelector('svg')).toHaveClass('md:h-40');
    fireEvent.click(screen.getByRole('button', { name: /Refresh ticket/ }));
    expect(onRefresh).toHaveBeenCalled();
  });
  it('ticket card missing QR + cached badge', () => {
    render(<OfflineTicketCard ticket={{ ...ticket, qrCodeData: null, ticket_code: null, updatedAt: null }} event={event} />);
    expect(screen.getByText(/QR unavailable offline/)).toBeInTheDocument();
    expect(screen.getByText('Cached')).toBeInTheDocument();
  });
  it('toggle PATCHes offline-status, busy state, success', async () => {
    let resolvePatch: (v: unknown) => void = () => {};
    mockedApi.patch.mockImplementation(() => new Promise((r) => { resolvePatch = r; }));
    const onChange = vi.fn();
    render(<DeviceOfflineToggle token="device-token-1" initialEnabled={false} lastSyncAt={new Date(Date.now() - 60000).toISOString()} onChange={onChange} />);
    expect(screen.getByText(/Last synced 1 minute ago/)).toBeInTheDocument();
    const sw = screen.getByRole('switch', { name: /Offline mode/ });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
    expect(sw).toBeDisabled();
    expect(screen.getByText(/Updating/)).toBeInTheDocument();
    resolvePatch({ data: { offline_enabled: true } });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(true));
    expect(mockedApi.patch).toHaveBeenCalledWith(
      '/notifications/device-tokens/device-token-1/offline-status', { offline_enabled: true });
  });
  it('toggle reverts + error on failure', async () => {
    mockedApi.patch.mockRejectedValue(new Error('offline'));
    render(<DeviceOfflineToggle token="device-token-1" initialEnabled />);
    const sw = screen.getByRole('switch', { name: /Offline mode/ });
    fireEvent.click(sw);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not update offline mode/);
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });
  it('sync status states + Sync Now 44px', () => {
    const onSync = vi.fn();
    const { rerender } = render(<OfflineSyncStatus isSyncing onSync={onSync} />);
    expect(screen.getAllByText('Syncing…').length).toBeGreaterThan(0);
    rerender(<OfflineSyncStatus lastSyncedAt={new Date(Date.now() - 5 * 60000).toISOString()} onSync={onSync} />);
    expect(screen.getByText('Last synced 5 minutes ago')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Sync Now' });
    expect(btn).toHaveClass('min-h-[44px]');
    fireEvent.click(btn);
    expect(onSync).toHaveBeenCalled();
    rerender(<OfflineSyncStatus syncError="network down" onSync={onSync} />);
    expect(screen.getByText('Sync failed: network down')).toBeInTheDocument();
    rerender(<OfflineSyncStatus onSync={onSync} />);
    expect(screen.getByText('Not synced yet')).toBeInTheDocument();
  });
});
