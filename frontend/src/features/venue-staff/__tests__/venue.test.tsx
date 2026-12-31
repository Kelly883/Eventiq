import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
    patch: vi.fn(),
  },
  showToast: (...args: unknown[]) => showToast(...args),
}));

vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1, name: 'Door Dana' }, logout: vi.fn() }),
}));

import VenueStaffDashboardPage from '../pages/VenueStaffDashboardPage';
import VenueStaffEventsPage from '../pages/VenueStaffEventsPage';
import VenueStaffManager from '../components/VenueStaffManager';

const VENUE_PAYLOAD = {
  data: [
    {
      id: 7,
      title: 'Secret Gala',
      starts_at: '2026-12-20T18:00:00+01:00',
      ends_at: '2026-12-20T23:00:00+01:00',
      venue_name: 'Private Hall',
      status: 'draft',
      visibility: 'private',
      tickets_sold: 40,
      checked_in: 12,
      access: 'staff',
    },
    {
      id: 8,
      title: 'My Own Show',
      starts_at: '2026-12-21T18:00:00+01:00',
      ends_at: null,
      venue_name: 'Arena',
      status: 'published',
      visibility: 'public',
      tickets_sold: 100,
      checked_in: 30,
      access: 'owner',
    },
  ],
  summary: {
    total_events: 2,
    upcoming_events: 2,
    today_events: 1,
    total_checked_in: 42,
    total_expected: 140,
  },
  meta: { current_page: 1, last_page: 1, total: 2 },
};

describe('venue door-staff UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('dashboard renders scoped summary counts and private/draft assignment with status', async () => {
    apiGet.mockResolvedValue({ data: VENUE_PAYLOAD });
    render(
      <MemoryRouter>
        <VenueStaffDashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Secret Gala')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/venue/events', {
      params: { page: 1, per_page: 50 },
    });
    // Real summary counts, not hardcoded zeros.
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('140')).toBeInTheDocument();
    // Private draft assignment is visible with status + visibility.
    expect(screen.getByText('draft')).toBeInTheDocument();
    expect(screen.getByText(/Visibility: private/i)).toBeInTheDocument();
    expect(screen.getByText(/Tickets sold: 40/)).toBeInTheDocument();
    expect(screen.getByText(/Checked in: 12/)).toBeInTheDocument();
    // Owner event can manage staff; staff-only assignment cannot.
    expect(screen.getAllByRole('button', { name: /manage door staff/i })).toHaveLength(1);
  });

  it('events page shows empty and error states', async () => {
    apiGet.mockResolvedValue({
      data: { data: [], summary: null, meta: { current_page: 1, last_page: 1, total: 0 } },
    });
    const { unmount } = render(
      <MemoryRouter>
        <VenueStaffEventsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: /no events available/i })).toBeInTheDocument();
    unmount();

    apiGet.mockRejectedValue({ response: { status: 422, data: { message: 'Venue unavailable' } } });
    render(
      <MemoryRouter>
        <VenueStaffEventsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Venue unavailable');
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('staff manager assigns by email, maps 422, lists and removes', async () => {
    apiGet
      .mockResolvedValueOnce({
        data: { data: [{ user_id: 3, name: 'Door Dana', email: 'dana@example.com' }] },
      })
      .mockResolvedValue({
        data: {
          data: [
            { user_id: 3, name: 'Door Dana', email: 'dana@example.com' },
            { user_id: 4, name: 'New Ned', email: 'ned@example.com' },
          ],
        },
      });
    apiPost.mockRejectedValueOnce({
      response: {
        status: 422,
        data: { message: 'Validation failed', errors: { email: ['No account with that email.'] } },
      },
    });
    apiPost.mockResolvedValue({ data: { data: { user_id: 4 } } });
    apiDelete.mockResolvedValue({ data: {} });
    // Removing door staff now asks for confirmation first.
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<VenueStaffManager eventId={8} />);
    expect(await screen.findByText('Door Dana')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/venue/events/8/staff');

    const input = screen.getByLabelText(/staff email/i);
    fireEvent.change(input, { target: { value: 'ghost@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /assign staff/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No account with that email.');

    fireEvent.change(input, { target: { value: 'ned@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /assign staff/i }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/venue/events/8/staff', {
        email: 'ned@example.com',
      }),
    );
    expect(await screen.findByText('New Ned')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /remove door dana/i }));
    await waitFor(() =>
      expect(apiDelete).toHaveBeenCalledWith('/venue/events/8/staff/3'),
    );
    await waitFor(() => expect(screen.queryByText('Door Dana')).not.toBeInTheDocument());
  });
});
