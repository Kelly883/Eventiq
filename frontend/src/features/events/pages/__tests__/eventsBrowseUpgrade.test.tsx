import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, loading: false }),
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../EventBrowsePage';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };

function mockApi(total: number, categories: unknown[] = []) {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events')
      return Promise.resolve({ data: { data: [], meta: { current_page: 1, last_page: 1, per_page: 12, total } } });
    if (url === '/categories') return Promise.resolve({ data: { data: categories } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

describe('EventBrowsePage upgrade', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
  afterEach(() => { Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true }); });

  it('hero shows real result count from query meta', async () => {
    mockApi(7, [{ id: 1, slug: 'music', name: 'Music', events_count: 7 }]);
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Discover events' })).toBeInTheDocument();
    expect(await screen.findByText('Events found')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('Categories')).toBeInTheDocument();
  });

  it('true-empty: calendar CTA, no redundant browse/clear', async () => {
    mockApi(0);
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    expect(await screen.findByText('No events yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View event calendar' })).toHaveAttribute('href', '/events/calendar');
    expect(screen.queryByText('Browse all events')).not.toBeInTheDocument();
    expect(screen.queryByText(/Clear search/)).not.toBeInTheDocument();
    // Zero inventory: search/sort/filter controls collapse entirely.
    expect(screen.queryByLabelText(/Search events/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Sort by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No categories yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Categories unavailable/)).not.toBeInTheDocument();
  });

  it('filtered-empty: clear CTA, no calendar CTA', async () => {
    mockApi(0);
    render(<MemoryRouter initialEntries={['/events?q=jazz']}><EventBrowsePage /></MemoryRouter>);
    expect(await screen.findByText('No matching events')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Clear search/ })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('link', { name: 'View event calendar' })).not.toBeInTheDocument();
  });

  it('mobile: filters toggle opens drawer', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    mockApi(7, [{ id: 1, slug: 'music', name: 'Music', events_count: 7 }]);
    render(<MemoryRouter initialEntries={['/events']}><EventBrowsePage /></MemoryRouter>);
    const toggle = await screen.findByRole('button', { name: /^Filters/ });
    expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(await screen.findByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear Filters' })).toBeInTheDocument();
  });
});
