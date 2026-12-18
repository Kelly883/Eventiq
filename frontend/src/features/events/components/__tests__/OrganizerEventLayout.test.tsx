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

  it('renders the tab outlet on success and redirects unknown subpaths to overview', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: { id: 5, title: 'Jazz Night', status: 'published', raw_status: 'published' } },
    });
    const router = renderLayout('/organizer/events/5/nonsense-tab');
    expect(await screen.findByText('Event Overview')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/organizer/events/5');
  });
});
