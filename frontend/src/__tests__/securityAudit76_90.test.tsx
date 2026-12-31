import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderHook, act, waitFor } from '@testing-library/react';
import { clampPage, MAX_PAGE } from '../features/admin/utils/pagination';
// @ts-ignore -- JS util module
import { recordPendingCheckout, claimCartClearForOrder } from '../features/checkout/utils/checkoutFlow';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('#83 admin page clamp', () => {
  it('caps an unbounded page at MAX_PAGE', () => {
    expect(clampPage('999999999')).toBe(MAX_PAGE);
    expect(clampPage(999999999)).toBe(10000);
    expect(clampPage('3')).toBe(3);
    expect(clampPage('0')).toBe(1);
    expect(clampPage('nope')).toBe(1);
    expect(clampPage('50', 10)).toBe(10);
  });
});

describe('#84 cart clear bound to the checkout attempt', () => {
  const cart = [{ event_id: 7, ticket_tier_id: 3, quantity: 2 }];
  beforeEach(() => sessionStorage.clear());

  it('opening a success link with no recorded attempt clears nothing', () => {
    expect(claimCartClearForOrder('order-1', cart)).toBe(false);
  });

  it('claims once for the recorded order + same cart, then is consumed', () => {
    recordPendingCheckout('order-1', cart);
    expect(claimCartClearForOrder('order-1', cart)).toBe(true);
    expect(claimCartClearForOrder('order-1', cart)).toBe(false);
  });

  it('does not clear a changed cart or a different order', () => {
    recordPendingCheckout('order-1', cart);
    expect(claimCartClearForOrder('order-2', cart)).toBe(false);
    // Marker still there for the real order, but cart changed since.
    expect(claimCartClearForOrder('order-1', [{ event_id: 9, ticket_tier_id: 1, quantity: 1 }])).toBe(false);
    // Consumed: a later visit cannot clear the new cart either.
    expect(claimCartClearForOrder('order-1', cart)).toBe(false);
  });

  it('callback/confirmation pages gate clearCart on the claim', () => {
    const callback = read('../features/checkout/pages/CheckoutCallbackPage.jsx');
    const confirmation = read('../features/checkout/pages/OrderConfirmationPage.jsx');
    expect(callback).toContain('if (claimCartClearForOrder(order.id, cart))');
    expect(confirmation).toContain('if (claimCartClearForOrder(order.id, cart))');
  });
});

describe('#85 one-time secret cleared on portal unmount', () => {
  it('DeveloperPortalPage clears key + secret in an unmount effect', () => {
    const page = read('../features/developer/pages/DeveloperPortalPage.jsx');
    expect(page).toContain('useEffect(() => () => {');
    expect(page).toContain('clearNewKey();');
    expect(page).toContain('clearNewSecret();');
  });
});

describe('#86/#87 email-template timeout ends the session', () => {
  it('both timers await logout() before navigating to /login', () => {
    const page = read('../features/email-notifications/pages/AdminEmailTemplateManagementPage.jsx');
    expect(page).toContain('const { user, logout } = useAuthContext();');
    expect(page).toContain('await logout();');
    expect(page).not.toContain("showToast('Session Timeout'");
  });
});

describe('#88 calendar aggregate cap', () => {
  it('service stops paging at MAX_CALENDAR_PAGES', async () => {
    vi.resetModules();
    const get = vi.fn(async (_path: string, { params }: any) => ({
      data: {
        data: {
          events: {
            data: Array.from({ length: 200 }, (_, i) => ({ id: `${params.page}-${i}` })),
            last_page: 999,
          },
        },
      },
    }));
    vi.doMock('../lib/api', () => ({ api: { get } }));
    const { eventsCalendarService, MAX_CALENDAR_PAGES, MAX_CALENDAR_EVENTS } =
      await import('../features/events-calendar/services/eventsCalendarService');
    const events = await eventsCalendarService.fetchCalendarEvents(new Date(2026, 11, 1));
    expect(get).toHaveBeenCalledTimes(MAX_CALENDAR_PAGES);
    expect(events.length).toBeLessThanOrEqual(MAX_CALENDAR_EVENTS);
    vi.doUnmock('../lib/api');
  });

  it('page refresh has an overlap guard and truncation notice', () => {
    const page = read('../features/events-calendar/pages/EventCalendarPage.jsx');
    expect(page).toContain('refreshInFlightRef.current');
    expect(page).toContain('eventsTruncated');
    expect(page).toContain('Math.min(lastPage, MAX_CALENDAR_PAGES)');
  });
});

describe('#89 discovery poll + retained-page cap', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('../lib/api');
  });

  it('poll refreshes only the first page and load-more stops at the cap', async () => {
    vi.resetModules();
    const get = vi.fn(async (_url: string, { params }: any) => ({
      data: {
        data: [{ id: `p${params.page}` }],
        meta: { current_page: params.page, last_page: 999, per_page: 1, total: 999 },
      },
    }));
    vi.doMock('../lib/api', () => ({ api: { get } }));
    const { useEventList, MAX_DISCOVERY_PAGES } =
      await import('../features/events/hooks/useDiscovery');

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useEventList({}));
    await waitFor(() => expect(result.current.events).toHaveLength(1));

    // Load pages up to the cap; hasNextPage then turns false.
    for (let i = 0; i < MAX_DISCOVERY_PAGES + 5; i += 1) {
      await act(async () => { await result.current.fetchNextPage(); });
    }
    expect(result.current.pages.length).toBe(MAX_DISCOVERY_PAGES);
    expect(result.current.hasNextPage).toBe(false);

    // One 30s poll tick = exactly one request (first page only),
    // not one per loaded page.
    const before = get.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(30000); });
    await act(async () => { await Promise.resolve(); });
    expect(get.mock.calls.length).toBe(before + 1);
    expect(get.mock.calls[get.mock.calls.length - 1][1].params.page).toBe(1);
  });
});

describe('#90 offline disable purges cache + secret', () => {
  it('toggle purges on disable and never stores a secret on disable', () => {
    const toggle = read('../features/offline/components/DeviceOfflineToggle.tsx');
    expect(toggle).toContain('await clearOfflineTicketData();');
    expect(toggle).toContain('if (next && secret) storeDeviceSecret(secret);');
  });

  it('clearOfflineTicketData clears stores, device token/secret and key', () => {
    const clear = read('../features/offline/services/clearOfflineData.ts');
    expect(clear).toContain('export async function clearOfflineTicketData');
    expect(clear).toContain('offlineTicketStore.clearAllStores()');
    expect(clear).toContain('clearStoredDeviceToken()');
    expect(clear).toContain('deleteOfflineDeviceKey()');
  });
});
