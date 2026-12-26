import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: vi.fn(),
  },
  showToast: (...args: unknown[]) => showToast(...args),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1, name: 'Kelechi' } }),
}));
const requestToken = vi.fn();
vi.mock('../../../config/firebase', () => ({
  requestNotificationPermissionAndToken: (...args: unknown[]) => requestToken(...args),
  onForegroundMessage: vi.fn().mockResolvedValue(() => {}),
}));

import NotificationBell from '../components/NotificationBell';
import NotificationsInboxPage from '../pages/NotificationsInboxPage';
import EnablePushButton from '../../push-notifications/components/EnablePushButton';
import { safeInternalPath } from '../notificationsApi';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

const ITEMS = [
  {
    id: 1,
    type: 'ticket',
    title: 'Ticket delivered',
    body: 'Your ticket is ready',
    data: { url: '/my-tickets/9' },
    read_at: null,
    created_at: '2026-12-18T10:00:00Z',
  },
  {
    id: 2,
    type: 'promo',
    title: 'External lure',
    body: 'Click me',
    data: { url: 'https://evil.example/phish' },
    read_at: null,
    created_at: '2026-12-18T09:00:00Z',
  },
  {
    id: 3,
    type: 'reminder',
    title: 'Old reminder',
    body: 'Already seen',
    data: { url: '/events/5' },
    read_at: '2026-12-17T09:00:00Z',
    created_at: '2026-12-17T09:00:00Z',
  },
];

describe('notifications UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPatch.mockResolvedValue({ data: {} });
    apiPost.mockResolvedValue({ data: {} });
  });

  it('safeInternalPath only allows same-origin absolute paths', () => {
    expect(safeInternalPath('/my-tickets/9?x=1')).toBe('/my-tickets/9?x=1');
    expect(safeInternalPath('https://evil.example')).toBeNull();
    expect(safeInternalPath('//evil.example')).toBeNull();
    expect(safeInternalPath('/\\evil.example')).toBeNull();
    expect(safeInternalPath('javascript:alert(1)')).toBeNull();
    expect(safeInternalPath('relative/path')).toBeNull();
    expect(safeInternalPath(null)).toBeNull();
  });

  it('bell shows unread badge capped at 99+', async () => {
    apiGet.mockResolvedValue({ data: { data: { unread_count: 150 } } });
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('notification-badge')).toHaveTextContent('99+');
    expect(apiGet).toHaveBeenCalledWith('/notifications/unread-count');
    expect(screen.getByRole('link', { name: /150 unread/i })).toHaveAttribute(
      'href',
      '/notifications',
    );
  });

  it('inbox lists, marks read on click, navigates only internal urls, mark-all works', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: ITEMS,
        meta: { unread_count: 2, current_page: 1, last_page: 2, total: 25 },
      },
    });
    render(
      <MemoryRouter initialEntries={['/notifications']}>
        <Routes>
          <Route path="/notifications" element={<NotificationsInboxPage />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ticket delivered')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/notifications', {
      params: { page: 1, per_page: 20 },
    });
    expect(screen.getByText(/2 unread/)).toBeInTheDocument();
    expect(screen.getByText(/page 1 of 2/i)).toBeInTheDocument();

    // External URL: marked read, never navigated to.
    fireEvent.click(screen.getByText('External lure'));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/notifications/2/read'));
    expect(screen.queryByTestId('location')).not.toBeInTheDocument();
    expect(screen.getByText('Ticket delivered')).toBeInTheDocument();

    // Mark all.
    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/notifications/read-all'));
    expect(await screen.findByText(/all caught up/i)).toBeInTheDocument();

    // Internal deep link navigates.
    fireEvent.click(screen.getByText('Ticket delivered'));
    expect(await screen.findByTestId('location')).toHaveTextContent('/my-tickets/9');
  });

  it('inbox empty and error states', async () => {
    apiGet.mockResolvedValue({
      data: { data: [], meta: { unread_count: 0, current_page: 1, last_page: 1, total: 0 } },
    });
    const { unmount } = render(
      <MemoryRouter>
        <NotificationsInboxPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/no notifications yet/i)).toBeInTheDocument();
    // True-empty: Browse Events CTA, no filter tabs, no disabled mark-all,
    // push card demoted below the empty state with EventIQ branding.
    expect(screen.getByRole('link', { name: /browse events/i })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark all read/i })).not.toBeInTheDocument();
    const emptyText = screen.getByText(/no notifications yet/i);
    const pushHeading = screen.getByRole('heading', { name: /push notifications/i });
    expect(
      emptyText.compareDocumentPosition(pushHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/even when EventIQ is closed/i)).toBeInTheDocument();
    unmount();

    apiGet.mockRejectedValue(new Error('down'));
    render(
      <MemoryRouter>
        <NotificationsInboxPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
  });

  it('hero shows real total/unread/read counts and segmented filter refetches unread only', async () => {
    apiGet
      .mockResolvedValueOnce({
        data: { data: ITEMS, meta: { unread_count: 2, current_page: 1, last_page: 1, total: 25 } },
      })
      .mockResolvedValueOnce({
        data: {
          data: ITEMS.filter((i) => !i.read_at),
          meta: { unread_count: 2, current_page: 1, last_page: 1, total: 2 },
        },
      });
    render(
      <MemoryRouter>
        <NotificationsInboxPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Ticket delivered')).toBeInTheDocument();
    // Real meta counts: total 25, unread 2, read derived 23.
    expect(screen.getByText('25')).toBeInTheDocument();
    expect(screen.getByText('23')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'All (25)' })).toHaveAttribute('aria-selected', 'true');
    // Type icon chips render per notification.
    expect(screen.getAllByTestId('notification-type-icon')).toHaveLength(3);

    fireEvent.click(screen.getByRole('tab', { name: 'Unread (2)' }));
    await waitFor(() =>
      expect(apiGet).toHaveBeenLastCalledWith('/notifications', {
        params: { page: 1, per_page: 20, unread_only: 1 },
      }),
    );
    expect(await screen.findByText('External lure')).toBeInTheDocument();
    expect(screen.queryByText('Old reminder')).not.toBeInTheDocument();
    // Filtered total must not overwrite the inbox total in the hero/tab.
    expect(screen.getByRole('tab', { name: 'All (25)' })).toBeInTheDocument();
  });

  it('unread filtered-empty is distinct and offers show-all', async () => {
    apiGet
      .mockResolvedValueOnce({
        data: { data: [ITEMS[2]], meta: { unread_count: 0, current_page: 1, last_page: 1, total: 1 } },
      })
      .mockResolvedValueOnce({
        data: { data: [], meta: { unread_count: 0, current_page: 1, last_page: 1, total: 0 } },
      })
      .mockResolvedValueOnce({
        data: { data: [ITEMS[2]], meta: { unread_count: 0, current_page: 1, last_page: 1, total: 1 } },
      });
    render(
      <MemoryRouter>
        <NotificationsInboxPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Old reminder')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Unread (0)' }));
    expect(await screen.findByText(/no unread notifications/i)).toBeInTheDocument();
    expect(screen.queryByText(/no notifications yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show all notifications/i }));
    expect(await screen.findByText('Old reminder')).toBeInTheDocument();
  });

  it('enable push requests permission only on click and registers the token', async () => {
    // jsdom has no Notification; provide a default-permission stub.
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn() });
    requestToken.mockResolvedValue('fcm-token-123');
    apiPost.mockResolvedValue({ data: {} });

    render(<EnablePushButton />);
    expect(requestToken).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /enable push notifications/i }));
    await waitFor(() => expect(requestToken).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/device-tokens', {
        token: 'fcm-token-123',
        provider: 'fcm',
        device_type: 'web',
        previous_token: null,
      }),
    );
    expect(await screen.findByText(/enabled on this device/i)).toBeInTheDocument();
    expect(localStorage.getItem('fcm_token')).toBe('fcm-token-123');
    vi.unstubAllGlobals();
  });
});
