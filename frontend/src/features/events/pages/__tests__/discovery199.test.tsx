import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: auth.user }),
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../EventBrowsePage';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const eventRow = {
  id: 1, title: 'Gala', start_datetime: '2027-01-10T18:00:00+01:00',
  venue_name: 'Hall', min_price: 1000, currency: 'NGN',
};

describe('step199 discovery browse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/events') {
        return Promise.resolve({
          data: { data: [eventRow], meta: { current_page: 1, last_page: 1, total: 1 } },
        });
      }
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      if (url === '/favorites/ids') return Promise.resolve({ data: { data: { ids: [] } } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
  });
  afterEach(() => vi.useRealTimers());

  it('organizer sees Create event; guest does not', async () => {
    auth.user = { id: 2, roles: [{ name: 'organizer' }] };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: /create event/i });
    expect(link).toHaveAttribute('href', '/organizer/events/create');
    unmount();
    auth.user = null;
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    await screen.findByText('Gala');
    expect(screen.queryByRole('link', { name: /create event/i })).not.toBeInTheDocument();
  });

  it('silently refreshes availability every 30s without skeleton', async () => {
    vi.useFakeTimers();
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    await act(async () => { await Promise.resolve(); });
    const calls = () => mockedApi.get.mock.calls.filter(([u]) => u === '/events').length;
    const before = calls();
    expect(before).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); });
    expect(calls()).toBe(before + 1);
    expect(screen.getByText('Gala')).toBeInTheDocument();
  });
});
