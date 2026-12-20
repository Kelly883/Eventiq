import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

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
