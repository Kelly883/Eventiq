import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
vi.mock('../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
}));

import { api } from '../../../lib/api';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../pages/EventBrowsePage';
import SearchBar from '../components/SearchBar';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const eventRow = {
  id: 1, title: 'Gala', start_datetime: '2027-01-10T18:00:00+01:00',
  venue_name: 'Hall', min_price: 1000, currency: 'NGN',
};

describe('step217 discovery state', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('categories failure does not blank the event list', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/events') return Promise.resolve({ data: { data: [eventRow], meta: { current_page: 1, last_page: 1, total: 1 } } });
      if (url === '/categories') return Promise.reject(new Error('categories down'));
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    expect(await screen.findByText('Gala')).toBeInTheDocument();
  });

  it('garbage price params are not sent to the API as NaN', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/events') return Promise.resolve({ data: { data: [eventRow], meta: { current_page: 1, last_page: 1, total: 1 } } });
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    render(
      <MemoryRouter initialEntries={['/events?min_price=abc&max_price=-5']}>
        <EventBrowsePage />
      </MemoryRouter>,
    );
    await screen.findByText('Gala');
    const eventsCall = mockedApi.get.mock.calls.find(([u]) => u === '/events');
    expect(eventsCall?.[1]?.params).not.toHaveProperty('min_price');
    expect(eventsCall?.[1]?.params).not.toHaveProperty('max_price');
  });

  it('search suggestions do not repopulate after the query is cleared', async () => {
    vi.useFakeTimers();
    let resolveSearch: (v: unknown) => void = () => {};
    mockedApi.get.mockReturnValue(new Promise((resolve) => { resolveSearch = resolve; }));
    render(<MemoryRouter><SearchBar label="Search events" /></MemoryRouter>);
    const input = screen.getByLabelText('Search events');
    fireEvent.change(input, { target: { value: 'ga' } });
    await act(async () => { vi.advanceTimersByTime(300); });
    fireEvent.change(input, { target: { value: 'g' } });
    await act(async () => {
      resolveSearch({ data: { data: [{ id: 9, title: 'Gala Night' }] } });
      await Promise.resolve();
    });
    expect(screen.queryByText('Gala Night')).not.toBeInTheDocument();
  });
});
