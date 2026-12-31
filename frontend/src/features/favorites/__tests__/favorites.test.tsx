import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiDelete = vi.fn();
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
    post: vi.fn(),
    patch: vi.fn(),
  },
  showToast: (...args: unknown[]) => showToast(...args),
}));

import FavoritesPage from '../FavoritesPage';
import { fetchFavoriteIds } from '../favoritesApi';

const ROWS = [
  {
    id: 101,
    event_id: 5,
    created_at: '2026-12-01T10:00:00Z',
    event: {
      id: 5,
      title: 'Lagos Jazz Night',
      start_datetime: '2027-01-10T18:00:00+01:00',
      end_datetime: '2027-01-10T23:00:00+01:00',
      venue_name: 'Eko Convention Centre',
      status: 'published',
      category: 'Music',
      organizer: { id: 9, displayName: 'Lagos Live Co', avatarUrl: null },
      ticket_tiers: [
        { id: 1, name: 'VIP', price: 15000, currency: 'NGN' },
        { id: 2, name: 'Regular', price: 5000, currency: 'NGN' },
      ],
    },
  },
  {
    id: 102,
    event_id: 6,
    event: {
      id: 6,
      title: 'Abuja Soul Session',
      starts_at: '2027-02-01T19:00:00+01:00',
      venue_name: 'Transcorp Hilton',
      status: 'published',
    },
  },
];

describe('favorites UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ids endpoint returns every favorite id (> one list page)', async () => {
    const ids = Array.from({ length: 45 }, (_, i) => i + 1);
    apiGet.mockResolvedValue({ data: { data: { ids } } });
    const result = await fetchFavoriteIds();
    expect(apiGet).toHaveBeenCalledWith('/favorites/ids');
    expect(result.size).toBe(45);
    expect(result.has(45)).toBe(true);
  });

  it('lists favorites with pagination and unfavorites from the list', async () => {
    apiGet.mockResolvedValue({
      data: { data: ROWS, meta: { current_page: 1, last_page: 2, total: 14 } },
    });
    apiDelete.mockResolvedValue({ data: {} });
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/favorites', {
      params: { page: 1, per_page: 12 },
    });
    expect(screen.getByText(/page 1 of 2/i)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /remove lagos jazz night from favorites/i }),
    );
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/favorites/5'));
    await waitFor(() =>
      expect(screen.queryByText('Lagos Jazz Night')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Abuja Soul Session')).toBeInTheDocument();
  });

  it('unfavorite failure rolls back with feedback', async () => {
    apiGet.mockResolvedValue({
      data: { data: ROWS, meta: { current_page: 1, last_page: 1, total: 2 } },
    });
    apiDelete.mockRejectedValue(new Error('down'));
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /remove lagos jazz night from favorites/i }),
    );
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        'Could not remove favorite',
        'Please try again.',
        'error',
      ),
    );
    expect(screen.getByText('Lagos Jazz Night')).toBeInTheDocument();
  });

  it('empty and error states', async () => {
    apiGet.mockResolvedValue({
      data: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    });
    const { unmount } = render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/no favorites yet/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Browse Events' })[0]).toHaveAttribute(
      'href',
      '/events',
    );
    unmount();

    apiGet.mockRejectedValue(new Error('down'));
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
  });
  it('hero shows the real meta.total and rich card facts; removal decrements it', async () => {
    apiGet.mockResolvedValue({
      data: { data: ROWS, meta: { current_page: 1, last_page: 2, total: 14 } },
    });
    apiDelete.mockResolvedValue({ data: {} });
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    expect(screen.getByText('14')).toBeInTheDocument();
    expect(screen.getByText(/saved events/i)).toBeInTheDocument();
    // Whole-card link, category chip, cheapest-tier from-price,
    // organizer displayName, saved date; no meaningless Published chip.
    expect(screen.getByRole('link', { name: /view lagos jazz night/i })).toHaveAttribute(
      'href',
      '/events/lagos-jazz-night-5',
    );
    expect(screen.getByText('Music')).toBeInTheDocument();
    expect(screen.getByText(/From ₦5,000\.00/)).toBeInTheDocument();
    expect(screen.getByText('Lagos Live Co')).toBeInTheDocument();
    expect(screen.getByText(/Saved .*2026/)).toBeInTheDocument();
    expect(screen.queryByText(/published/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Ended')).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /remove lagos jazz night from favorites/i }),
    );
    await waitFor(() => expect(screen.getByText('13')).toBeInTheDocument());
    expect(screen.queryByText('14')).not.toBeInTheDocument();
  });

  it('ended events get an Ended badge; removing state is per-item and honest', async () => {
    const endedRow = {
      id: 103,
      event_id: 7,
      created_at: '2026-01-01T10:00:00Z',
      event: {
        id: 7,
        title: 'Old Gala',
        start_datetime: '2020-01-10T18:00:00Z',
        end_datetime: '2020-01-10T23:00:00Z',
        venue_name: 'Old Hall',
        status: 'published',
        category: null,
        organizer: null,
        ticket_tiers: [],
      },
    };
    apiGet.mockResolvedValue({
      data: { data: [endedRow, ROWS[1]], meta: { current_page: 1, last_page: 1, total: 2 } },
    });
    let resolveDelete: (value: unknown) => void = () => {};
    apiDelete.mockImplementation(
      () => new Promise((resolve) => { resolveDelete = resolve; }),
    );
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Old Gala')).toBeInTheDocument();
    expect(screen.getByText('Ended')).toBeInTheDocument();

    const removeBtn = screen.getByRole('button', { name: /remove old gala from favorites/i });
    fireEvent.click(removeBtn);
    // Card stays visible, disabled, labelled Removing… until DELETE resolves;
    // the other card's Remove stays usable.
    expect(await screen.findByRole('button', { name: /remove old gala from favorites/i }))
      .toBeDisabled();
    expect(screen.getByText('Removing…')).toBeInTheDocument();
    expect(screen.getByText('Old Gala')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /remove abuja soul session from favorites/i }),
    ).not.toBeDisabled();

    resolveDelete({ data: {} });
    await waitFor(() => expect(screen.queryByText('Old Gala')).not.toBeInTheDocument());
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('loading shows skeleton and an em-dash total, never an invented count', () => {
    apiGet.mockImplementation(() => new Promise(() => {}));
    const { container } = render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/loading favorites/i);
  });
});
