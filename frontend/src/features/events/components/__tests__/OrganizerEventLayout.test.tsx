import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';


// jsdom's AbortSignal is not undici's, so react-router's internal
// `new Request(url, { signal })` throws under vitest (same shim as the
// useUnsavedChangesBlocker test). No loaders/actions here.
class TestRequest {
  url: string;
  signal?: AbortSignal;
  method: string;
  constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
    this.url = String(input);
    this.signal = init.signal ?? undefined;
    this.method = init.method ?? 'GET';
  }
}
globalThis.Request = TestRequest as unknown as typeof Request;

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX layout
import OrganizerEventLayout, { OrganizerEventCatchAllRedirect } from '../OrganizerEventLayout';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

function renderLayout(initialEntry = '/organizer/events/5/pricing') {
  const router = createMemoryRouter(
    [
      {
        path: '/organizer/events/:eventId',
        element: <OrganizerEventLayout />,
        children: [
          { index: true, element: <div>Event Overview</div> },
          { path: 'pricing', element: <div>Pricing Tab</div> },
          { path: '*', element: <OrganizerEventCatchAllRedirect /> },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('OrganizerEventLayout', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows Access Denied (not generic load error) for a non-owner 403', async () => {
    mockedApi.get.mockRejectedValue({
      response: { status: 403, data: { message: 'You do not own this event.' } },
    });
    renderLayout();
    expect(await screen.findByText('Access Denied')).toBeTruthy();
    expect(screen.getByText('You do not own this event.')).toBeTruthy();
    expect(screen.queryByText('Unable to load event')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows Event Not Found for 404', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 404, data: {} } });
    renderLayout();
    expect(await screen.findByText('Event Not Found')).toBeTruthy();
    expect(screen.queryByText('Access Denied')).toBeNull();
  });

  it('shows a retryable generic error for other failures', async () => {
    mockedApi.get.mockRejectedValue({
      response: { status: 500, data: { message: 'Server exploded' } },
    });
    renderLayout();
    expect(await screen.findByText('Unable to load event')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('shows tier-count badge on the Ticket Tiers tab (step 251)', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: { id: 5, title: 'Jazz Night', status: 'published', raw_status: 'published', ticket_tiers: [{ id: 1 }, { id: 2 }, { id: 3 }] } },
    });
    renderLayout('/organizer/events/5');
    const badge = await screen.findByLabelText('3 ticket tiers configured');
    expect(badge.textContent).toBe('3');
    expect(screen.getByRole('link', { name: /Ticket Tiers/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Pricing/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Inventory/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Analytics/ })).toBeTruthy();
  });

  it('step 253: low-stock badge on Inventory tab only when a tier is low', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: { id: 5, title: 'Jazz Night', status: 'published', raw_status: 'published',
        ticket_tiers: [{ id: 1, quantity: 100, sold_count: 95 }, { id: 2, quantity: 100, sold_count: 10 }, { id: 3, quantity: 50, sold_count: 50 }] } },
    });
    renderLayout('/organizer/events/5');
    // 5 available = low; 90 available = fine; 0 available = sold out, not low.
    const badge = await screen.findByLabelText('1 tier low on stock');
    expect(badge.textContent).toBe('1');
  });

  it('step 253: no low-stock badge when stock is healthy', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: { id: 5, title: 'Jazz Night', status: 'published', raw_status: 'published',
        ticket_tiers: [{ id: 1, quantity: 100, sold_count: 10 }] } },
    });
    renderLayout('/organizer/events/5');
    await screen.findByLabelText('1 ticket tier configured');
    expect(screen.queryByLabelText(/low on stock/)).toBeNull();
  });

  it('renders the tab outlet on success and redirects unknown subpaths to overview', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: { id: 5, title: 'Jazz Night', status: 'published', raw_status: 'published' } },
    });
    const router = renderLayout('/organizer/events/5/nonsense-tab');
    expect(await screen.findByText('Event Overview')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/organizer/events/5');
  });
});
