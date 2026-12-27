import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const offlineState = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../features/offline/hooks/useOfflineSync', () => ({ useOfflineSync: () => offlineState.current }));
vi.mock('../features/offline/services/deviceToken', () => ({ getDeviceSecret: () => 'secret' }));
const apiGet = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JSX components
import { UserTable } from '../features/admin/components/users/UserTable';
// @ts-ignore
import { EventTable } from '../features/admin/components/events/EventTable';
// @ts-ignore
import { PaymentTable } from '../features/admin/components/payments/PaymentTable';
// @ts-ignore
import OfflineSyncSettingsPage from '../features/offline/pages/OfflineSyncSettingsPage';
// @ts-ignore
import PaymentMethodsPage from '../features/payment/pages/PaymentMethodsPage';
import { useLocalizationPreferencesStore, useDeviceSyncStore } from '../features/accessibility-localization/store/preferencesStores';

describe('PRD 266-270 wiring', () => {
  beforeEach(() => { apiGet.mockReset(); document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });

  it('266: explicit View Profile/Event/Order actions select the row', () => {
    const onUser = vi.fn(); const onEvent = vi.fn(); const onPay = vi.fn();
    render(<>
      <UserTable loading={false} users={[{ id: 1, name: 'Ada', email: 'a@x.io', role: 'attendee', status: 'active' }]} onRowClick={onUser} />
      <EventTable loading={false} events={[{ id: 2, title: 'Show', status: 'flagged', ticketsSold: 1, attendeeCount: 1, revenue: 10 }]} onRowClick={onEvent} />
      <PaymentTable loading={false} payments={[{ id: 3, gatewayReference: 'REF1', buyerEmail: 'b@x.io', currency: 'NGN', amount: 100, status: 'failed' }]} onRowClick={onPay} />
    </>);
    fireEvent.click(screen.getByRole('button', { name: 'View Profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'View Event' }));
    fireEvent.click(screen.getByRole('button', { name: 'View order for payment REF1' }));
    expect(onUser).toHaveBeenCalled(); expect(onEvent).toHaveBeenCalled(); expect(onPay).toHaveBeenCalled();
  });

  it('268: ?sync=1 auto-syncs once when enabled and online', async () => {
    const sync = vi.fn().mockResolvedValue(true);
    offlineState.current = { tickets: [], lastSyncedAt: null, isSyncing: false, syncError: null, sync, clearCached: vi.fn() };
    render(<MemoryRouter initialEntries={['/settings/offline-sync?sync=1']}><OfflineSyncSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
  });

  it('269: language preview applies RTL immediately and reverts unsaved', async () => {
    useLocalizationPreferencesStore.getState().resetStore();
    useLocalizationPreferencesStore.getState().updateLanguage('ar');
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
    useLocalizationPreferencesStore.getState().revertLanguagePreview();
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'));
    expect(useLocalizationPreferencesStore.getState().preferences.language).toBe('en');
  });

  it('269: device sync reports success/failure to caller for toast', async () => {
    const store = useDeviceSyncStore.getState();
    store.resetStore();
    useDeviceSyncStore.getState().registerSyncHandler(async () => true);
    await expect(useDeviceSyncStore.getState().syncAllDevices()).resolves.toBe(true);
    useDeviceSyncStore.getState().registerSyncHandler(async () => false);
    await expect(useDeviceSyncStore.getState().syncAllDevices()).resolves.toBe(false);
  });

  it('270: ?highlight rings the newly added payment method', async () => {
    apiGet.mockResolvedValue({ data: { data: [
      { id: 1, brand: 'Visa', lastFour: '4242', gateway: 'paystack', isDefault: true, chargeable: true },
      { id: 2, brand: 'Mastercard', lastFour: '5555', gateway: 'flutterwave', isDefault: false, chargeable: true },
    ] } });
    render(<MemoryRouter initialEntries={['/settings/payment-methods?highlight=2']}><PaymentMethodsPage /></MemoryRouter>);
    expect(await screen.findByText(/Mastercard/)).toBeInTheDocument();
    expect(document.getElementById('payment-method-2')?.className).toContain('ring-2');
    expect(document.getElementById('payment-method-1')?.className ?? '').not.toContain('ring-2');
  });
});
