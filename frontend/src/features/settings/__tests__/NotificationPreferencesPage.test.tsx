import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPatch = vi.fn();
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    post: vi.fn(),
    delete: vi.fn(),
  },
  showToast: (...args: unknown[]) => showToast(...args),
}));

import { MemoryRouter } from 'react-router-dom';
import NotificationPreferencesPage from '../pages/NotificationPreferencesPage';
const renderPage = () => render(<MemoryRouter><NotificationPreferencesPage /></MemoryRouter>);

const SERVER_PREFS = {
  email_ticket_updates: true,
  email_event_reminders: true,
  email_marketing: false,
  push_notifications_enabled: true,
  push_ticket_updates: true,
  push_event_reminders: false,
  push_checkin_alerts: true,
  push_marketing: false,
};

describe('NotificationPreferencesPage', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPatch.mockReset();
    showToast.mockReset();
    apiGet.mockResolvedValue({ data: { data: SERVER_PREFS } });
  });

  it('loads server state through the shared client and reflects it', async () => {
    renderPage();
    const marketing = await screen.findAllByRole('switch', { name: 'Offers and recommendations' });
    expect(apiGet).toHaveBeenCalledWith('/users/me/notification-preferences');
    // Email marketing off, push marketing off; email reminders on, push reminders off.
    expect(marketing[0]).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: 'Event reminders' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('switch', { name: 'Event Reminders' })).toHaveAttribute('aria-checked', 'false');
    // PRD 208 master + four push categories.
    expect(screen.getByRole('switch', { name: 'Enable Push Notifications' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('switch', { name: 'Ticket Confirmations' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Check-in Alerts' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('switch', { name: 'Promotional Messages' })).toBeInTheDocument();
  });

  it('persists a toggle with a snake_case payload', async () => {
    apiPatch.mockResolvedValue({ data: { data: { ...SERVER_PREFS, email_marketing: true } } });
    renderPage();
    const marketing = await screen.findAllByRole('switch', { name: 'Offers and recommendations' });
    fireEvent.click(marketing[0]);
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/users/me/notification-preferences', {
        email_marketing: true,
      }),
    );
    await waitFor(() => expect(marketing[0]).toHaveAttribute('aria-checked', 'true'));
    // PRD 259: success toast on save.
    expect(showToast).toHaveBeenCalledWith('Preferences saved', expect.anything(), 'success');
    expect(showToast).not.toHaveBeenCalledWith(
      'Could not save preference',
      expect.anything(),
      'error',
    );
  });

  it('rolls back and shows an error when the save fails (no fake success)', async () => {
    apiPatch.mockRejectedValue({
      response: { status: 500, data: { message: 'Server exploded' } },
    });
    renderPage();
    const reminders = [await screen.findByRole('switch', { name: 'Event reminders' })];
    expect(reminders[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(reminders[0]);
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Could not save preference',
        'Something went wrong. Please try again.',
        'error',
      ),
    );
    expect(reminders[0]).toHaveAttribute('aria-checked', 'true');
  });

  it('shows a load error with retry instead of default toggles', async () => {
    apiGet.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'Prefs unavailable' } },
    });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByRole('switch')).toHaveLength(8);
  });
});

describe('PRD 203 delivery methods', () => {
  it('shows email verification, phone, dashboard and language from the real profile', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/profile')
        ? { data: { data: { id: 1, name: 'Amina', email: 'amina@example.com', phone: '+2348000000000', avatar_url: null, email_verified_at: '2026-12-01T00:00:00Z', created_at: null, roles: [] } } }
        : { data: { data: SERVER_PREFS } }));
    renderPage();
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('+2348000000000')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Change language' })).toHaveAttribute('href', '/settings/language');
  });
});

describe('PRD 208 push master switch', () => {
  it('master off disables sub-toggles and persists push_notifications_enabled', async () => {
    apiGet.mockResolvedValue({ data: { data: SERVER_PREFS } });
    apiPatch.mockResolvedValue({ data: { data: { ...SERVER_PREFS, push_notifications_enabled: false } } });
    renderPage();
    const master = await screen.findByRole('switch', { name: 'Enable Push Notifications' });
    fireEvent.click(master);
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/users/me/notification-preferences', {
      push_notifications_enabled: false,
    }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Check-in Alerts' })).toBeDisabled());
    expect(screen.getByRole('switch', { name: 'Ticket Confirmations' })).toBeDisabled();
  });
});

describe('save-error placement and profile failure', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPatch.mockReset();
    showToast.mockReset();
  });

  it('an email toggle failure renders its error in the email section, not push', async () => {
    apiGet.mockResolvedValue({ data: { data: SERVER_PREFS } });
    apiPatch.mockRejectedValue({ response: { status: 500, data: { message: 'boom' } } });
    renderPage();
    const reminders = await screen.findByRole('switch', { name: 'Event reminders' });
    fireEvent.click(reminders);
    const alert = await screen.findByRole('alert');
    expect(alert.closest('section')).toHaveTextContent('Email notifications');
    expect(alert.closest('section')).not.toHaveTextContent('Push notifications');
  });

  it('profile fetch failure does not leave the email row stuck on Loading', async () => {
    let profileFails = true;
    apiGet.mockImplementation((url: string) => {
      if (url.endsWith('/profile')) {
        return profileFails
          ? Promise.reject(new Error('down'))
          : Promise.resolve({
              data: {
                data: {
                  id: 1, name: 'Amina', email: 'amina@example.com', phone: null,
                  avatar_url: null, email_verified_at: null, created_at: null, roles: [],
                },
              },
            });
      }
      return Promise.resolve({ data: { data: SERVER_PREFS } });
    });
    renderPage();
    expect(await screen.findByText(/Could not load your email address/)).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    profileFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
  });
});
