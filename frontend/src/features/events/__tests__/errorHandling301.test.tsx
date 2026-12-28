import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ get: vi.fn(), showToast: vi.fn(), toastError: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: mocks.showToast,
  showToastWithAction: vi.fn(),
}));
vi.mock('../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: mocks.toastError, info: vi.fn() },
}));

// @ts-ignore JSX pages
import EventBrowsePage from '../pages/EventBrowsePage';
// @ts-ignore JSX pages
import EventDetailPage from '../pages/EventDetailPage';
import SearchBar from '../components/SearchBar';
import { CartProvider } from '../../checkout/context/CartContext';

const EVENT = {
  id: 5, title: 'Lagos Jazz Night', venue_name: 'Eko Convention Centre',
  start_datetime: '2027-01-10T18:00:00+01:00', banner_image_url: null,
  ticket_price: 4000, tickets_remaining: 10, capacity: 100,
  ticket_tiers: [{ id: 11, name: 'Regular', price: 4000, currency: 'NGN', is_available: true }],
};
const listOk = (meta = {}) => Promise.resolve({
  data: { data: [EVENT], meta: { current_page: 1, last_page: 3, per_page: 12, total: 30, ...meta } },
});
const LocationProbe = () => {
  const l = useLocation();
  return <div data-testid="location">{`${l.pathname}${l.search}`}</div>;
};
const renderBrowse = (entry = '/events') => render(
  <MemoryRouter initialEntries={[entry]}><EventBrowsePage /><LocationProbe /></MemoryRouter>,
);

describe('PRD 301 discovery error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it('failed sort change keeps loaded events, notifies, and reverts the sort', async () => {
    mocks.get.mockImplementation((url: string, opts?: any) => {
      if (url === '/categories') return Promise.resolve({ data: { data: [{ id: 1, slug: 'music', name: 'Music' }] } });
      if (url === '/events' && opts?.params?.sort === 'price_asc') return Promise.reject(new Error('Network Error'));
      if (url === '/events') return listOk();
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderBrowse();
    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/sort by/i), { target: { value: 'price_asc' } });
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/previous|try again/i), 'error'));
    expect(screen.getByText('Lagos Jazz Night')).toBeInTheDocument();
    await waitFor(() => expect((screen.getByLabelText(/sort by/i) as HTMLSelectElement).value).toBe('date_asc'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('price_asc');
  });

  it('429 on first load shows the wait message and disables Retry for the cooldown', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      return Promise.reject({ response: { status: 429, data: { message: 'Too Many Attempts.' } } });
    });
    renderBrowse();
    expect(await screen.findByText(/Too many requests, please wait a moment/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeDisabled();
  });

  it('invalid category shows Category not found with a link to browse all', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/categories') return Promise.resolve({ data: { data: [{ id: 1, slug: 'music', name: 'Music' }] } });
      if (url === '/events') return Promise.resolve({ data: { data: [], meta: { current_page: 1, last_page: 1, per_page: 12, total: 0 } } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderBrowse('/events?category=nope-not-real');
    expect(await screen.findByText(/Category not found/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /browse all events/i })).toHaveAttribute('href', '/events');
  });

  it('invalid filter value is reset to default with a notification', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      if (url === '/events') return listOk();
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderBrowse('/events?filter=bogus');
    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('bogus'));
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/filter/i), 'error');
    // The bogus filter never reached the API.
    const eventCalls = mocks.get.mock.calls.filter(([u]) => u === '/events');
    expect(eventCalls.every(([, o]: any) => o?.params?.filter !== 'bogus')).toBe(true);
  });

  it('detail 404 says Event no longer available (no existence reveal)', async () => {
    mocks.get.mockRejectedValue({ response: { status: 404, data: { message: 'Not found' } } });
    render(
      <MemoryRouter initialEntries={['/events/999']}>
        <CartProvider>
          <Routes><Route path="/events/:eventId" element={<EventDetailPage />} /></Routes>
        </CartProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Event no longer available/i)).toBeInTheDocument();
    expect(screen.queryByText(/does not exist/i)).not.toBeInTheDocument();
  });

  it('pricing failure notifies, related failure is inline with retry, details stay visible', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/events/5') return Promise.resolve({ data: { data: { ...EVENT, description: 'Live jazz.' } } });
      return Promise.reject(new Error('Network Error'));
    });
    render(
      <MemoryRouter initialEntries={['/events/5']}>
        <CartProvider>
          <Routes><Route path="/events/:eventId" element={<EventDetailPage />} /></Routes>
        </CartProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/pricing/i)));
    // Related failures are inline (section persists with Retry), not a toast.
    expect(await screen.findByText(/Could not load related events/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(mocks.toastError).not.toHaveBeenCalledWith(expect.stringMatching(/related/i));
    expect(screen.getByText('Live jazz.')).toBeInTheDocument();
  });

  it('search failure shows Search temporarily unavailable; empty shows No events found', async () => {
    mocks.get.mockRejectedValue(new Error('Network Error'));
    const { unmount } = render(<MemoryRouter><SearchBar label="Search events" /></MemoryRouter>);
    const input = screen.getByLabelText(/search events/i);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'jazz' } });
    expect(await screen.findByText(/Search temporarily unavailable/i, {}, { timeout: 3000 })).toBeInTheDocument();
    unmount();

    mocks.get.mockResolvedValue({ data: { data: [] } });
    render(<MemoryRouter><SearchBar label="Search events" /></MemoryRouter>);
    const input2 = screen.getByLabelText(/search events/i);
    fireEvent.focus(input2);
    fireEvent.change(input2, { target: { value: 'zzzz' } });
    expect(await screen.findByText(/No events found/i, {}, { timeout: 3000 })).toBeInTheDocument();
  });
});
