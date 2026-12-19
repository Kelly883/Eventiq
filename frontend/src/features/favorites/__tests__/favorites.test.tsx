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
    event: {
      id: 5,
      title: 'Lagos Jazz Night',
      starts_at: '2027-01-10T18:00:00+01:00',
      venue_name: 'Eko Convention Centre',
      status: 'published',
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
    unmount();

    apiGet.mockRejectedValue(new Error('down'));
    render(
      <MemoryRouter>
        <FavoritesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
  });
});
