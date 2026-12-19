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

import NotificationPreferencesPage from '../pages/NotificationPreferencesPage';

const SERVER_PREFS = {
  email_ticket_updates: true,
  email_event_reminders: true,
  email_marketing: false,
  push_ticket_updates: true,
  push_event_reminders: false,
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
    render(<NotificationPreferencesPage />);
    const marketing = await screen.findAllByRole('switch', { name: 'Offers and recommendations' });
    expect(apiGet).toHaveBeenCalledWith('/users/me/notification-preferences');
    // Email marketing off, push marketing off; email reminders on, push reminders off.
    expect(marketing[0]).toHaveAttribute('aria-checked', 'false');
    const reminders = screen.getAllByRole('switch', { name: 'Event reminders' });
    expect(reminders[0]).toHaveAttribute('aria-checked', 'true');
    expect(reminders[1]).toHaveAttribute('aria-checked', 'false');
  });

  it('persists a toggle with a snake_case payload', async () => {
    apiPatch.mockResolvedValue({ data: { data: { ...SERVER_PREFS, email_marketing: true } } });
    render(<NotificationPreferencesPage />);
    const marketing = await screen.findAllByRole('switch', { name: 'Offers and recommendations' });
    fireEvent.click(marketing[0]);
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/users/me/notification-preferences', {
        email_marketing: true,
      }),
    );
    await waitFor(() => expect(marketing[0]).toHaveAttribute('aria-checked', 'true'));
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
    render(<NotificationPreferencesPage />);
    const reminders = await screen.findAllByRole('switch', { name: 'Event reminders' });
    expect(reminders[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(reminders[0]);
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Could not save preference',
        'Server exploded',
        'error',
      ),
    );
    expect(reminders[0]).toHaveAttribute('aria-checked', 'true');
  });

  it('shows a load error with retry instead of default toggles', async () => {
    apiGet.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'Prefs unavailable' } },
    });
    render(<NotificationPreferencesPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Prefs unavailable');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByRole('switch')).toHaveLength(6);
  });
});
