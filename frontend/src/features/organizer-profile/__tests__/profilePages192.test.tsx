import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, createMemoryRouter, RouterProvider } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1' }, organizerId: 7 }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JSX pages
import OrganizerPublicProfilePage from '../pages/OrganizerPublicProfilePage';
// @ts-ignore
import OrganizerProfileSettingsPage from '../pages/OrganizerProfileSettingsPage';
// @ts-ignore
import OrganizerProfileEditPage from '../pages/OrganizerProfileEditPage';
// @ts-ignore JSX hook
import { useOrganizerProfile } from '../hooks/useOrganizerProfile';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

describe('step192 OrganizerPublicProfilePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizers/7') {
        return Promise.resolve({
          data: {
            data: {
              id: 7, displayName: 'Lagos Live', bio: 'Gigs', avatarUrl: null,
              email: 'hello@lagoslive.example', phone: '+2348000000000',
              website: 'https://lagoslive.example',
              socialLinks: { twitter: 'https://x.example/lagoslive' },
              brandingColors: { primaryColor: '#123456', accentColor: '#abcdef' },
              totalEventsCreated: 3, totalTicketsSold: 42, isPublic: true,
            },
          },
        });
      }
      if (url === '/organizers/7/events') {
        return Promise.resolve({
          data: {
            events: [{
              id: 99, title: 'Marina Night', date: '2027-01-10T19:00:00Z',
              thumbnailUrl: null, ticketsAvailable: 12, ticketsSold: 8,
            }],
            total: 1, limit: 20, offset: 0,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('shows public contact/social/website and real event cards', async () => {
    render(
      <MemoryRouter initialEntries={['/o/7']}>
        <Routes><Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText('hello@lagoslive.example')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /twitter/i })).toHaveAttribute(
      'href', 'https://x.example/lagoslive');
    expect(await screen.findByText('Marina Night')).toBeInTheDocument();
    expect(screen.getByText(/12 tickets available/i)).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/organizers/7/events',
      expect.objectContaining({ params: expect.objectContaining({ status: 'upcoming' }) }));
    expect(screen.getByRole('button', { name: /share profile/i })).toBeInTheDocument();
  });
});

describe('step192 OrganizerProfileSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizers/me/profile-settings') {
        return Promise.resolve({
          data: {
            data: {
              organizerId: 7, isPublic: true, emailPublic: false, phonePublic: false,
              hideSocialLinks: false, hideBrandingColors: false,
              notificationPreferences: { ticketSales: true },
              totalEventsCreated: 3, totalTicketsSold: 42,
              memberSince: '2025-06-01T00:00:00Z', verificationStatus: 'verified',
            },
          },
        });
      }
      if (url === '/organizer/profile/audit-log') {
        return Promise.resolve({
          data: {
            data: [{ id: 1, action: 'profile_updated', created_at: '2026-12-19T10:00:00Z' }],
            meta: { total: 1 },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('shows status/member-since stats and loads profile audit log', async () => {
    render(<MemoryRouter><OrganizerProfileSettingsPage /></MemoryRouter>);
    expect(await screen.findByText(/member since/i)).toBeInTheDocument();
    expect(screen.getByText(/verified/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /profile change history/i }));
    expect(await screen.findByText(/profile_updated/)).toBeInTheDocument();
  });
});

describe('step220 organizer profile state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string, opts?: { params?: { offset?: number } }) => {
      if (url === '/organizers/7') {
        return Promise.resolve({ data: { data: { id: 7, displayName: 'Lagos Live', bio: 'Gigs', isPublic: true, totalEventsCreated: 25, totalTicketsSold: 1 } } });
      }
      if (url === '/organizers/7/events') {
        const offset = opts?.params?.offset ?? 0;
        const count = offset === 0 ? 20 : 5;
        return Promise.resolve({
          data: {
            events: Array.from({ length: count }, (_, i) => ({
              id: offset + i + 1, title: `Show ${offset + i + 1}`,
              date: '2027-01-10T19:00:00Z', thumbnailUrl: null, ticketsAvailable: 3,
            })),
            total: 25, limit: 20, offset,
          },
        });
      }
      if (url === '/organizers/me') {
        return Promise.resolve({ data: { data: { id: 7, displayName: 'Lagos Live' } } });
      }
      return Promise.resolve({ data: {} });
    });
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 7, displayName: 'Renamed' } } });
  });

  it('public events load more appends instead of capping at 20', async () => {
    render(
      <MemoryRouter initialEntries={['/o/7']}>
        <Routes><Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Show 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /load more events \(20 of 25\)/i }));
    expect(await screen.findByText('Show 25')).toBeInTheDocument();
    expect(screen.getByText('Show 1')).toBeInTheDocument();
  });
});

describe('step220 useOrganizerProfile hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockResolvedValue({ data: { data: { id: 7, displayName: 'Lagos Live' } } });
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 7, displayName: 'Renamed' } } });
  });

  it('loads own profile, updates it, and clears on demand', async () => {
    const { result } = renderHook(() => useOrganizerProfile());
    await waitFor(() => expect(result.current.profile?.displayName).toBe('Lagos Live'));
    expect(result.current.loading).toBe(false);
    await act(async () => { await result.current.updateProfile({ displayName: 'Renamed' }); });
    expect(result.current.profile?.displayName).toBe('Renamed');
    act(() => result.current.clear());
    expect(result.current.profile).toBeNull();
  });

  it('404 is notSetUp, not an error', async () => {
    mockedApi.get.mockRejectedValue(Object.assign(new Error('nf'), { response: { status: 404 } }));
    const { result } = renderHook(() => useOrganizerProfile());
    await waitFor(() => expect(result.current.notSetUp).toBe(true));
    expect(result.current.error).toBeNull();
    expect(result.current.profile).toBeNull();
  });
});

describe('step250 organizer profile wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizers/me') {
        return Promise.resolve({ data: { data: { id: 7, displayName: 'Lagos Live' } } });
      }
      if (url.startsWith('/organizers/')) {
        return Promise.resolve({ data: { data: { id: 7, displayName: 'Lagos Live', isPublic: true }, events: [], total: 0 } });
      }
      return Promise.resolve({ data: {} });
    });
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 7, displayName: 'Renamed Live' } } });
  });

  it('owner sees Edit Profile on own public profile; other profiles do not show it', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/o/7']}>
        <Routes><Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /edit profile/i })).toHaveAttribute('href', '/organizer/profile/edit');
    unmount();

    render(
      <MemoryRouter initialEntries={['/o/8']}>
        <Routes><Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /edit profile/i })).toBeNull();
  });

  it('saving the edit form redirects to the public profile', async () => {
    // Data router: edit page uses useBlocker (unsaved changes).
    class TestRequest {
      url: string; signal?: AbortSignal; method: string;
      constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
        this.url = String(input); this.signal = init.signal ?? undefined; this.method = init.method ?? 'GET';
      }
    }
    globalThis.Request = TestRequest as unknown as typeof Request;
    const router = createMemoryRouter(
      [{
        path: '*',
        element: (
          <Routes>
            <Route path="/organizer/profile/edit" element={<OrganizerProfileEditPage />} />
            <Route path="/o/:organizerId" element={<div>Public profile page</div>} />
          </Routes>
        ),
      }],
      { initialEntries: ['/organizer/profile/edit'] },
    );
    render(<RouterProvider router={router} />);
    const nameInput = await screen.findByLabelText(/display name/i) as HTMLInputElement;
    await waitFor(() => expect(nameInput.value).toBe('Lagos Live'));
    fireEvent.change(nameInput, { target: { value: 'Renamed Live' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));
    expect(await screen.findByText('Public profile page')).toBeInTheDocument();
    expect(mockedApi.patch).toHaveBeenCalledWith('/organizers/me/update',
      expect.objectContaining({ displayName: 'Renamed Live' }));
  });
});
