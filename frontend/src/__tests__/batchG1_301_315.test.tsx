import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const m = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn(),
  showToast: vi.fn(), showToastWithAction: vi.fn(), clearToasts: vi.fn(),
  auth: {
    user: null as null | Record<string, unknown>,
    loading: false,
    organizerId: 7,
    sessionExpired: false,
    setSessionExpired: vi.fn(),
    checkAdminAccess: () => false,
    login: vi.fn(),
  },
}));

vi.mock('../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => m.apiGet(...a),
    post: (...a: unknown[]) => m.apiPost(...a),
    delete: (...a: unknown[]) => m.apiDelete(...a),
    patch: vi.fn(), put: vi.fn(),
  },
  showToast: (...a: unknown[]) => m.showToast(...a),
  showToastWithAction: (...a: unknown[]) => m.showToastWithAction(...a),
  clearToasts: (...a: unknown[]) => m.clearToasts(...a),
}));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => m.auth,
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../features/common/components/BrandLogo', () => ({
  default: () => <div>logo</div>,
}));

// @ts-expect-error plain JSX page
import EventBrowsePage from '../features/events/pages/EventBrowsePage';
// @ts-expect-error plain JSX page
import OrganizerProfileSettingsPage from '../features/organizer-profile/pages/OrganizerProfileSettingsPage';
// @ts-expect-error plain JSX component
import CameraScanner from '../features/check-in/components/CameraScanner';
// @ts-expect-error plain JSX page
import LoginPage from '../features/auth/pages/LoginPage';
// @ts-expect-error plain JSX guards
import { ProtectedRoute } from '../features/auth/components/RouteGuards';
// @ts-expect-error plain JS util
import { savePendingWishlist, peekPendingWishlist, consumePendingWishlist } from '../features/events/utils/pendingWishlist';
import { deliverySettingsErrorMessage } from '../features/ticket-delivery/utils/deliveryErrors';
import {
  captureException, captureUnexpected, initMonitoring,
  monitoringConfigured, __resetMonitoringForTests,
} from '../lib/monitoring';
import { ExportCsvButton, AnalyticsRangeControls } from '../features/analytics/components/AnalyticsShared';

const BROWSE_EVENT = {
  id: 5, title: 'Lagos Jazz Night', venue_name: 'Eko Convention Centre',
  start_datetime: '2027-01-10T18:00:00+01:00', banner_image_url: null,
  ticket_price: 4000, tickets_remaining: 10, capacity: 100,
  ticket_tiers: [{ id: 11, name: 'Regular', price: 4000, currency: 'NGN', is_available: true }],
};

function mockBrowseApi(favoriteIds: number[] = []) {
  m.apiGet.mockImplementation((url: string) => {
    if (url === '/events') return Promise.resolve({
      data: { data: [BROWSE_EVENT], meta: { current_page: 1, last_page: 1, per_page: 12, total: 1 } },
    });
    if (url === '/categories') return Promise.resolve({ data: { data: [] } });
    if (url === '/favorites/ids') return Promise.resolve({ data: { data: { ids: favoriteIds } } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  m.auth.user = null;
  __resetMonitoringForTests();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('301 wishlist sign-in modal + retry after login', () => {
  it('pending wishlist persists, consumes exactly once, expires after TTL', () => {
    savePendingWishlist(5, '/events');
    expect(peekPendingWishlist()?.eventId).toBe(5);
    expect(consumePendingWishlist()?.eventId).toBe(5);
    expect(consumePendingWishlist()).toBeNull();
    sessionStorage.setItem('eventiq:pending-wishlist', JSON.stringify({
      eventId: 5, action: 'add', createdAt: Date.now() - 31 * 60 * 1000,
    }));
    expect(peekPendingWishlist()).toBeNull();
  });

  it('guest heart click opens sign-in modal and persists intent; Not now clears it', async () => {
    mockBrowseApi();
    m.apiPost.mockRejectedValue({ response: { status: 401 } });
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    const heart = await screen.findByRole('button', { name: /add lagos jazz night to favorites/i });
    fireEvent.click(heart);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Sign in to save this event/)).toBeInTheDocument();
    expect(peekPendingWishlist()?.eventId).toBe(5);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(peekPendingWishlist()).toBeNull();
  });

  it('after login return, pending wishlist add retries once and heart fills', async () => {
    m.auth.user = { id: 1, role: 'attendee', roles: [{ name: 'attendee' }] };
    savePendingWishlist(5, '/events');
    mockBrowseApi([5]);
    m.apiPost.mockResolvedValue({ data: {} });
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    await waitFor(() => expect(m.apiPost).toHaveBeenCalledWith(
      '/favorites', { event_id: 5 }, { skipSessionExpired: true }));
    expect(await screen.findByRole('button', { name: /remove lagos jazz night from favorites/i }))
      .toBeInTheDocument();
    expect(peekPendingWishlist()).toBeNull();
    expect(m.apiPost).toHaveBeenCalledTimes(1);
  });
});

describe('302/309 monitoring abstraction', () => {
  it('no DSN: strict no-op, never claims reporting', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', '');
    expect(monitoringConfigured()).toBe(false);
    expect(captureException(new Error('boom'), { area: 'fraud' })).toBe(false);
    expect(captureUnexpected({ response: { status: 500 } }, { area: 'analytics' })).toBe(false);
    await expect(initMonitoring()).resolves.toBe(false);
  });

  it('expected 4xx are not reported even when configured', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://examplePublicKey@o0.ingest.sentry.io/0');
    expect(monitoringConfigured()).toBe(true);
    expect(captureUnexpected({ response: { status: 403 } }, { area: 'fraud' })).toBe(false);
    expect(captureUnexpected({ response: { status: 429 } }, { area: 'analytics' })).toBe(false);
  });
});

describe('306 organizer profile deletion UI', () => {
  const settings = {
    organizerId: 7, isPublic: true, emailPublic: false, phonePublic: false,
    hideSocialLinks: false, hideBrandingColors: false,
    notificationPreferences: { ticketSales: true },
    totalEventsCreated: 2, totalTicketsSold: 10,
    memberSince: '2026-01-01T00:00:00Z', verificationStatus: 'verified',
  };
  it('typed confirmation gates delete; 409 blockers keep dialog + button', async () => {
    m.auth.user = { id: 1, role: 'organizer', roles: [{ name: 'organizer' }] };
    m.apiGet.mockResolvedValue({ data: { data: settings } });
    m.apiDelete.mockRejectedValue({
      response: { status: 409, data: {
        message: 'Your organizer profile cannot be deleted yet: 1 published upcoming event(s) must finish or be cancelled first.',
        blockers: { active_events: 1, pending_payouts: 0 },
      } },
    });
    render(
      <MemoryRouter initialEntries={['/organizer/profile/settings']}>
        <Routes>
          <Route path="/organizer/profile/settings" element={<OrganizerProfileSettingsPage />} />
          <Route path="/dashboard" element={<div>Dashboard</div>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Delete my organizer profile/ }));
    const confirmBtn = screen.getByRole('button', { name: /Permanently delete profile/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type DELETE to confirm/), { target: { value: 'DELETE' } });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);
    expect(await screen.findByText(/cannot be deleted yet/)).toBeInTheDocument();
    expect(m.apiDelete).toHaveBeenCalledWith('/organizers/me/profile', { data: { confirmation: 'DELETE' } });
    // Dialog and (re-gated) button remain available after failure.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Permanently delete profile/ })).toBeInTheDocument();
  });
});

describe('309 analytics range validation + export progress', () => {
  const range = { startDate: '2026-12-01', endDate: '2026-11-01', interval: 'day' as const, timezone: 'UTC' };
  it('range controls show validation error with aria wiring', () => {
    render(<AnalyticsRangeControls params={range} invalid={[]} rangeError="End date must be on or after start date." onChange={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/End date must be on or after start date/);
    expect(screen.getByLabelText('End date')).toHaveAttribute('aria-invalid', 'true');
  });

  it('large export asks first; cancelling makes no request', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<ExportCsvButton eventId="7" params={{ startDate: '2026-01-01', endDate: '2026-12-31', interval: 'month', timezone: 'UTC' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/365 days/));
    expect(m.apiGet).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('export shows real download progress while fetching', async () => {
    let resolveGet: (v: unknown) => void = () => {};
    m.apiGet.mockImplementation((_url: string, config: { onDownloadProgress?: (e: unknown) => void }) => {
      config.onDownloadProgress?.({ loaded: 50, total: 100 });
      return new Promise((resolve) => { resolveGet = resolve; });
    });
    render(<ExportCsvButton eventId="7" params={{ startDate: '2026-11-01', endDate: '2026-11-30', interval: 'day', timezone: 'UTC' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const bar = await screen.findByRole('progressbar', { name: 'Export progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText(/Downloading export… 50%/)).toBeInTheDocument();
    resolveGet({ data: new Blob(['a,b']), headers: {} });
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
  });
});

describe('313 delivery verification error handling', () => {
  const err = (status: number, message: string) => ({
    response: { status, data: { message, errors: { code: [message] } } },
  });
  it('distinguishes wrong / expired / cooldown / sms-unavailable / offline', () => {
    expect(deliverySettingsErrorMessage(err(422, 'That code is incorrect.'), 'x'))
      .toBe('Invalid verification code');
    expect(deliverySettingsErrorMessage(err(422, 'That code is invalid or has expired. Request a new one.'), 'x'))
      .toBe('That code has expired. Request a new one.');
    expect(deliverySettingsErrorMessage(err(422, 'Please wait a minute before requesting another code.'), 'x'))
      .toBe('Please wait a minute before requesting another code.');
    expect(deliverySettingsErrorMessage(err(501, 'SMS verification is not available yet'), 'x'))
      .toMatch(/SMS verification is not available/);
    expect(deliverySettingsErrorMessage({ message: 'Network Error' }, 'x'))
      .toMatch(/Could not reach the server/);
    expect(deliverySettingsErrorMessage(err(429, 'Too Many Attempts.'), 'x'))
      .toBe('Too many changes, please wait a minute');
  });
});

describe('315 camera permission + auth redirect-back', () => {
  it('denied camera shows settings instructions, permission state and retry', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) },
    });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn().mockResolvedValue({ state: 'denied', addEventListener: vi.fn(), removeEventListener: vi.fn() }) },
    });
    render(<CameraScanner onScan={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Start Camera/ }));
    expect(await screen.findByText(/How to allow camera access/)).toBeInTheDocument();
    expect(screen.getByText(/Site settings/)).toBeInTheDocument();
    expect(screen.getByText(/Browser camera permission: denied/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByText(/manual ticket entry below/)).toBeInTheDocument();
  });

  it('logged-out /check-in redirects to login, then back to check-in after sign-in', async () => {
    m.auth.login.mockImplementation(async () => {
      const user = { id: 1, role: 'venue_staff', roles: [{ name: 'venue_staff' }] };
      m.auth.user = user;
      return { user };
    });
    render(
      <MemoryRouter initialEntries={['/check-in?eventId=9']}>
        <Routes>
          <Route path="/check-in" element={
            <ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}>
              <div>Check-in desk</div>
            </ProtectedRoute>} />
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );
    // Landed on login (protected check-in not shown).
    const email = await screen.findByLabelText(/email/i);
    expect(screen.queryByText('Check-in desk')).not.toBeInTheDocument();
    fireEvent.change(email, { target: { value: 'staff@example.com' } });
    fireEvent.change(screen.getByPlaceholderText(/Enter your password/), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in to Eventiq/ }));
    expect(await screen.findByText('Check-in desk')).toBeInTheDocument();
  });
});
