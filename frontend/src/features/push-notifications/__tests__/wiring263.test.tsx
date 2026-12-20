import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
const apiPatch = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    patch: (...a: unknown[]) => apiPatch(...a),
    post: vi.fn(), delete: vi.fn(),
  },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1 }, loading: false, checkAdminAccess: () => true }),
}));

import NotificationPreferencesPage from '../../settings/pages/NotificationPreferencesPage';
// @ts-ignore -- JS module without declarations
import AdminPushTemplateManagementPage from '../components/AdminPushTemplateManagementPage';

const PREFS_OFF = {
  email_ticket_updates: true, email_event_reminders: true, email_marketing: false,
  push_notifications_enabled: false, push_ticket_updates: true,
  push_event_reminders: false, push_checkin_alerts: true, push_marketing: false,
};

const stubNotification = (permission: string, requestResult?: string) => {
  const requestPermission = vi.fn().mockResolvedValue(requestResult ?? permission);
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission },
  });
  return requestPermission;
};

describe('PRD 263 push permission flow', () => {
  beforeEach(() => { vi.clearAllMocks(); apiGet.mockResolvedValue({ data: { data: PREFS_OFF } }); });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).Notification; });

  it('denied permission: preference is NOT saved as enabled', async () => {
    stubNotification('default', 'denied');
    render(<MemoryRouter><NotificationPreferencesPage /></MemoryRouter>);
    const toggle = await screen.findByRole('switch', { name: 'Enable Push Notifications' });
    fireEvent.click(toggle);
    expect(await screen.findByText(/push notifications stay off/)).toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('already-denied permission: no save, warning shown', async () => {
    stubNotification('denied');
    render(<MemoryRouter><NotificationPreferencesPage /></MemoryRouter>);
    const toggle = await screen.findByRole('switch', { name: 'Enable Push Notifications' });
    fireEvent.click(toggle);
    expect((await screen.findAllByText(/blocked for Eventiq/)).length).toBeGreaterThan(0);
    expect(apiPatch).not.toHaveBeenCalled();
  });

  it('granted permission: preference saves as enabled', async () => {
    stubNotification('default', 'granted');
    apiPatch.mockResolvedValue({ data: { data: { ...PREFS_OFF, push_notifications_enabled: true } } });
    render(<MemoryRouter><NotificationPreferencesPage /></MemoryRouter>);
    const toggle = await screen.findByRole('switch', { name: 'Enable Push Notifications' });
    fireEvent.click(toggle);
    await waitFor(() => expect(apiPatch).toHaveBeenCalled());
    expect(JSON.stringify(apiPatch.mock.calls)).toContain('push_notifications_enabled');
  });
});

describe('PRD 263 push-template deep link', () => {
  beforeEach(() => vi.clearAllMocks());

  it('/admin/settings/push-templates/:templateId opens that template for editing', async () => {
    const template = { id: 42, name: 'Deep Linked', type: 'custom', title: 'Hi', body: 'Body', isActive: true };
    apiGet.mockImplementation((url: string) => Promise.resolve(
      url === '/admin/push-templates/42'
        ? { data: { data: template } }
        : { data: { data: [], meta: { total: 0, current_page: 1, last_page: 1 } } },
    ));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/admin/settings/push-templates/42']}>
          <Routes>
            <Route path="/admin/settings/push-templates/*" element={<AdminPushTemplateManagementPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('dialog', { name: 'Edit Push Template' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Deep Linked')).toBeInTheDocument();
  });
});
