import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), post: vi.fn(), delete: vi.fn(), put: vi.fn(), patch: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
const pricingSvc = vi.hoisted(() => ({
  getPricingWindows: vi.fn(), createPricingWindow: vi.fn(),
  updatePricingWindow: vi.fn(), deletePricingWindow: vi.fn(), restorePricingWindow: vi.fn(),
  getPricingPreview: vi.fn(),
}));
vi.mock('../features/pricing/services/pricingService', () => ({ pricingService: pricingSvc }));
const ticketingSvc = vi.hoisted(() => ({ getTicketTiers: vi.fn(), updateTicketTiers: vi.fn() }));
vi.mock('../features/ticketing/services/ticketingService', () => ({ ticketingService: ticketingSvc }));
const roleSvc = vi.hoisted(() => ({
  listUsers: vi.fn(), listAuditLog: vi.fn(), myPermissions: vi.fn(), myPermissionRequests: vi.fn(),
}));
vi.mock('../features/roles/services/roleService', () => ({ roleService: roleSvc }));
const eventSvc = vi.hoisted(() => ({ getList: vi.fn(), getById: vi.fn() }));
vi.mock('../features/events/services/eventService.js', () => ({ eventService: eventSvc }));

import PaymentMethodsPage from '../features/payment/pages/PaymentMethodsPage';
// @ts-expect-error plain JS store
import { useEventStore } from '../features/events/store/useEventStore';
import { useEventList, useEventSearch, useEventFilters } from '../features/events/hooks/useDiscovery';
// @ts-expect-error plain JS hooks
import { useOrganizerEventListInfinite, useEventForm } from '../features/events/hooks/useEventList';
import { setAuthToken, getAuthToken, clearAuthToken } from '../features/auth/services/authTokenStorage';
import {
  useAdminRoleStore, useAdminAuditLogStore, useUserPermissionsStore, resetRolesStores,
} from '../features/roles/store/rolesStores';
// @ts-expect-error plain JS hook
import { useTicketTiers } from '../features/ticketing/hooks/useTicketTiers';
// @ts-expect-error plain JS hooks
import { usePricingWindows } from '../features/pricing/hooks/usePricingWindows';
// @ts-expect-error plain JS hooks
import { usePricingForm, useTimelineData } from '../features/pricing/hooks/usePricingForm';
import { analyticsRetry, analyticsRetryDelay } from '../features/analytics/hooks/analyticsRetry';
import { useDemographicInsights } from '../features/analytics/hooks/useDemographicInsights';
import { analyticsService } from '../features/analytics/services/analyticsService';

const testClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={testClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  resetRolesStores();
  useEventStore.getState().clearAllFilters();
  useEventStore.getState().clearWishlist();
  clearAuthToken();
});
afterEach(() => vi.useRealTimers());

describe('216 payment methods', () => {
  it('Add New Card opens explanatory modal, never a PAN form', async () => {
    apiGet.mockResolvedValue({ data: { data: [] } });
    render(<MemoryRouter><PaymentMethodsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add New Card' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/never collects card numbers/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/card number/i)).not.toBeInTheDocument();
    expect(document.querySelector('input')).toBeNull();
  });
});

describe('217 discovery state', () => {
  it('store filters, wishlist, clear', () => {
    const s = useEventStore.getState();
    s.setSelectedCategory('music'); s.setPriceRange(100, 500); s.setLocationSearch('Lagos');
    s.addToWishlist(7); s.toggleWishlist(8); s.toggleWishlist(7);
    const after = useEventStore.getState();
    expect(after.selectedCategory).toBe('music');
    expect(after.priceMin).toBe(100);
    expect(after.wishlistIds).toEqual([8]);
    after.clearAllFilters();
    expect(useEventStore.getState().selectedCategory).toBeNull();
    expect(useEventStore.getState().wishlistIds).toEqual([8]);
  });

  it('useEventList appends pages', async () => {
    apiGet.mockImplementation((_url: string, opts: any) => Promise.resolve({
      data: {
        data: [{ id: opts.params.page }],
        meta: { current_page: opts.params.page, last_page: 2, total: 2 },
      },
    }));
    const { result } = renderHook(() => useEventList({}), { wrapper });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    await act(async () => { await result.current.loadMore(); });
    expect(result.current.events.map((e: any) => e.id)).toEqual([1, 2]);
  });

  it('useEventSearch debounces and skips short queries', async () => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue({ data: { data: [{ id: 1, title: 'Gala' }] } });
    const { result, rerender } = renderHook(({ q }) => useEventSearch(q), { initialProps: { q: 'g' } });
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(apiGet).not.toHaveBeenCalled();
    rerender({ q: 'ga' }); rerender({ q: 'gal' });
    await act(async () => { vi.advanceTimersByTime(299); });
    expect(apiGet).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); await Promise.resolve(); });
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(apiGet).toHaveBeenCalledWith('/events/public/search', { params: { q: 'gal' } });
    expect(result.current.suggestions).toHaveLength(1);
  });

  it('useEventFilters fetches once across mounts (cached)', async () => {
    apiGet.mockResolvedValue({ data: { data: { categories: [{ slug: 'music', name: 'Music' }], price_range: { min: 0, max: 10 }, date_ranges: [] } } });
    const client = new QueryClient();
    const w = ({ children }: any) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const first = renderHook(() => useEventFilters(), { wrapper: w });
    await waitFor(() => expect(first.result.current.categories).toHaveLength(1));
    first.unmount();
    const second = renderHook(() => useEventFilters(), { wrapper: w });
    await waitFor(() => expect(second.result.current.categories).toHaveLength(1));
    expect(apiGet).toHaveBeenCalledTimes(1);
  });
});

describe('218 auth token storage deviation', () => {
  it('default is sessionStorage; remember-me is localStorage', () => {
    setAuthToken('tok-session', false);
    expect(sessionStorage.getItem('auth_token')).toBe('tok-session');
    expect(localStorage.getItem('auth_token')).toBeNull();
    setAuthToken('tok-remember', true);
    expect(localStorage.getItem('auth_token')).toBe('tok-remember');
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(getAuthToken()).toBe('tok-remember');
    clearAuthToken();
    expect(getAuthToken()).toBeNull();
  });
});

describe('219 roles stores', () => {
  it('filter change resets page and selection; role patch in place', async () => {
    roleSvc.listUsers.mockResolvedValue({
      users: [{ id: 'u1', role: { id: 1, name: 'attendee' } }], total: 1, page: 1, limit: 20,
    });
    const store = useAdminRoleStore.getState();
    store.setPage(3); store.toggleSelect('u1');
    store.setRoleFilter('organizer');
    expect(useAdminRoleStore.getState().page).toBe(1);
    expect(useAdminRoleStore.getState().selectedIds).toEqual([]);
    await act(async () => { await useAdminRoleStore.getState().loadUsers(); });
    expect(roleSvc.listUsers).toHaveBeenCalledWith(expect.objectContaining({ role: 'organizer' }));
    useAdminRoleStore.getState().applyRoleToUsers(['u1'], { id: 2, name: 'organizer' });
    expect(useAdminRoleStore.getState().users[0].role.name).toBe('organizer');
  });

  it('audit log filters and appends', async () => {
    roleSvc.listAuditLog
      .mockResolvedValueOnce({ logs: [{ id: 1 }], total: 2, page: 1, limit: 10 })
      .mockResolvedValueOnce({ logs: [{ id: 2 }], total: 2, page: 2, limit: 10 });
    useAdminAuditLogStore.getState().setActionFilter('role_assigned');
    await act(async () => { await useAdminAuditLogStore.getState().loadFirstPage(); });
    await act(async () => { await useAdminAuditLogStore.getState().loadMore(); });
    expect(useAdminAuditLogStore.getState().logs?.map((l: any) => l.id)).toEqual([1, 2]);
    expect(roleSvc.listAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'role_assigned', page: 2 }),
    );
  });

  it('user permissions store loads independently and tracks requests', async () => {
    roleSvc.myPermissions.mockResolvedValue({ permissions: [] });
    roleSvc.myPermissionRequests.mockRejectedValue(new Error('down'));
    await act(async () => {
      await useUserPermissionsStore.getState().loadMine(() => 'requests failed');
    });
    expect(useUserPermissionsStore.getState().myPerms).toEqual({ permissions: [] });
    expect(useUserPermissionsStore.getState().requestsError).toBe('requests failed');
    useUserPermissionsStore.getState().addPendingRequest({ id: 'r1', status: 'pending' });
    useUserPermissionsStore.getState().updateRequestStatus('r1', 'approved');
    expect(useUserPermissionsStore.getState().myRequests?.[0].status).toBe('approved');
  });
});

describe('221 organizer event state', () => {
  it('infinite list appends; form dirty tracks snapshot', async () => {
    eventSvc.getList.mockImplementation((params: any) => Promise.resolve({
      data: [{ id: params.page }],
      meta: { current_page: params.page, last_page: 2, total: 2 },
    }));
    const { result } = renderHook(
      () => useOrganizerEventListInfinite({ status: 'upcoming', per_page: 15 }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    await act(async () => { await result.current.loadMore(); });
    expect(result.current.events.map((e: any) => e.id)).toEqual([1, 2]);

    const form = renderHook(
      ({ snap }) => useEventForm(snap),
      { initialProps: { snap: { title: 'A' } } },
    );
    expect(form.result.current.isDirty).toBe(false);
    form.rerender({ snap: { title: 'B' } });
    expect(form.result.current.isDirty).toBe(true);
    act(() => form.result.current.markSaved());
    expect(form.result.current.isDirty).toBe(false);
  });
});

describe('222 ticket tiers', () => {
  it('dirty, resetTiers discards, save clears dirty, failure preserves', async () => {
    ticketingSvc.getTicketTiers.mockResolvedValue({
      event: { id: 5 },
      tiers: [{ id: 1, name: 'GA', price: '1000', quantity: '10' }],
    });
    ticketingSvc.updateTicketTiers.mockResolvedValue({});
    const { result } = renderHook(() => useTicketTiers(5));
    await waitFor(() => expect(result.current.tiers).toHaveLength(1));
    act(() => result.current.updateTier(0, { name: 'VIP' }));
    expect(result.current.isDirty).toBe(true);
    act(() => result.current.resetTiers());
    expect(result.current.tiers[0].name).toBe('GA');
    expect(result.current.isDirty).toBe(false);

    act(() => result.current.addTier({ name: 'Early', price: '500', quantity: '5' }));
    await act(async () => { await result.current.saveTiers(5); });
    expect(result.current.isDirty).toBe(false);

    ticketingSvc.updateTicketTiers.mockRejectedValueOnce(new Error('boom'));
    act(() => result.current.updateTier(0, { name: 'Changed' }));
    await act(async () => {
      await expect(result.current.saveTiers(5)).rejects.toThrow('boom');
    });
    expect(result.current.tiers[0].name).toBe('Changed');
    expect(result.current.isDirty).toBe(true);
  });

  it('validation blocks save', async () => {
    ticketingSvc.getTicketTiers.mockResolvedValue({ event: { id: 5 }, tiers: [] });
    const { result } = renderHook(() => useTicketTiers(5));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.addTier({ name: '', price: '0', quantity: '0' }));
    let ok: boolean | undefined;
    await act(async () => { ok = await result.current.saveTiers(5); });
    expect(ok).toBe(false);
    expect(Object.keys(result.current.fieldErrors).length).toBeGreaterThan(0);
    expect(ticketingSvc.updateTicketTiers).not.toHaveBeenCalled();
  });
});

describe('223 pricing', () => {
  const win = {
    id: 1, window_name: 'Early', ticket_category_id: 9,
    start_date_time: '2027-01-01T00:00:00Z', end_date_time: '2027-01-10T00:00:00Z',
    price: 100, quantity_limit: null, priority: 0, is_active: true, deleted_at: null,
  };
  it('optimistic create/update/delete roll back on failure', async () => {
    pricingSvc.getPricingWindows.mockResolvedValue({ windows: [win], total: 1 });
    const { result } = renderHook(() => usePricingWindows(5));
    await waitFor(() => expect(result.current.windows).toHaveLength(1));

    pricingSvc.createPricingWindow.mockRejectedValueOnce(new Error('no'));
    await act(async () => {
      await expect(result.current.createWindow({ ...win, id: undefined })).rejects.toThrow('no');
    });
    expect(result.current.windows).toHaveLength(1);
    expect(result.current.total).toBe(1);

    pricingSvc.updatePricingWindow.mockRejectedValueOnce(new Error('no'));
    await act(async () => {
      await expect(result.current.updateWindow(1, { price: 999 })).rejects.toThrow('no');
    });
    expect(result.current.windows[0].price).toBe(100);

    pricingSvc.deletePricingWindow.mockRejectedValueOnce(new Error('no'));
    await act(async () => {
      await expect(result.current.deleteWindow(1)).rejects.toThrow('no');
    });
    expect(result.current.windows[0].deleted_at).toBeNull();
  });

  it('usePricingForm validates overlap/price/dates and resets', () => {
    const initial = {
      window_name: '', ticket_category_id: '9',
      start_date_time: '2027-01-05T00:00', end_date_time: '2027-01-01T00:00',
      price: '0', quantity_limit: '0', priority: '0', is_active: true,
    };
    const { result } = renderHook(() => usePricingForm(initial, {
      existingWindows: [win], eventEnd: '2027-02-01T00:00:00Z',
    }));
    let errors: any;
    act(() => { errors = result.current.validate(); });
    expect(errors.window_name).toBeTruthy();
    expect(errors.end_date_time).toBeTruthy();
    expect(errors.price).toBeTruthy();
    expect(errors.quantity_limit).toBeTruthy();
    act(() => result.current.setField('window_name', 'X'));
    expect(result.current.isDirty).toBe(true);
    act(() => result.current.reset());
    expect(result.current.form.window_name).toBe('');
    expect(result.current.isDirty).toBe(false);
  });

  it('useTimelineData sorts and computes fields', () => {
    const later = { ...win, id: 2, start_date_time: '2027-01-20T00:00:00Z', end_date_time: '2027-01-30T00:00:00Z' };
    const { result } = renderHook(() => useTimelineData(
      [later, win], '2027-02-01T00:00:00Z', new Date('2027-01-05T00:00:00Z'),
    ));
    expect(result.current.items.map((i: any) => i.window.id)).toEqual([1, 2]);
    expect(result.current.items[0].isActive).toBe(true);
    expect(result.current.items[0].percentageComplete).toBeGreaterThan(0);
    expect(result.current.items[1].daysUntilStart).toBe(15);
  });
});

describe('225 analytics', () => {
  it('retry: network/5xx/429 retry with backoff, 401/403 do not', () => {
    expect(analyticsRetry(0, new Error('net'))).toBe(true);
    expect(analyticsRetry(0, { response: { status: 500 } })).toBe(true);
    expect(analyticsRetry(0, { response: { status: 429 } })).toBe(true);
    expect(analyticsRetry(0, { response: { status: 401 } })).toBe(false);
    expect(analyticsRetry(0, { response: { status: 403 } })).toBe(false);
    expect(analyticsRetry(3, new Error('net'))).toBe(false);
    expect(analyticsRetryDelay(0)).toBe(1000);
    expect(analyticsRetryDelay(2)).toBe(4000);
  });

  it('demographics lazy: no fetch until expanded, no fabricated geography', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: {
          event: { id: 5, title: 'E' }, range: {}, totals_by_currency: [], timeline: [],
          tiers: [{ tier_id: 1, name: 'GA', currency: 'NGN', net_tickets: 3 }],
          available_tiers: [], tier_id: null, trends_by_currency: [], lastUpdatedAt: null,
        },
      },
    });
    const params = { startDate: '2027-01-01', endDate: '2027-01-31', timezone: 'UTC', interval: 'day' } as any;
    const { result, rerender } = renderHook(
      ({ open }) => useDemographicInsights('5', params, open),
      { wrapper, initialProps: { open: false } },
    );
    await act(async () => {});
    expect(apiGet).not.toHaveBeenCalled();
    rerender({ open: true });
    await waitFor(() => expect(result.current.byTier).toHaveLength(1));
    expect(result.current.geographic).toBeNull();
  });

  it('service sends tier + transaction pagination params', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: {
          event: { id: 5, title: 'E' }, range: {}, totals_by_currency: [], timeline: [],
          tiers: [], available_tiers: [{ tier_id: 9, name: 'VIP' }], tier_id: 9,
          trends_by_currency: [], lastUpdatedAt: null,
          breakdowns: { by_status: [], by_payment_method: [] },
          tabs: {
            transactions: [], transactions_total: 120, transactions_page: 2,
            transactions_per_page: 50, transactions_last_page: 3,
            funnel: [], cohorts: {}, pricing: [], channels: [],
          },
        },
      },
    });
    const params = { startDate: '2027-01-01', endDate: '2027-01-31', timezone: 'UTC', interval: 'day' } as any;
    const data = await analyticsService.getDetailed(5, params, {
      tierId: 9, transactionsPage: 2, transactionsPerPage: 50,
    });
    expect(apiGet).toHaveBeenCalledWith(
      '/organizer/events/5/analytics/detailed',
      expect.objectContaining({
        params: expect.objectContaining({
          tier_id: 9, transactions_page: 2, transactions_per_page: 50,
        }),
      }),
    );
    expect(data.tabs.transactions_last_page).toBe(3);
    expect(data.available_tiers[0].name).toBe('VIP');
  });
});
