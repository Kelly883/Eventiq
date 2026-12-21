import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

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
  api: { get: vi.fn(), put: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../services/ticketingService', () => ({
  ticketingService: {
    getTicketTiers: vi.fn(),
    updateTicketTiers: vi.fn(async () => ({})),
  },
}));

import { ticketingService } from '../../services/ticketingService';
import { showToast } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import TicketTierManagementPage from '../TicketTierManagementPage';

const mockedService = ticketingService as unknown as {
  getTicketTiers: ReturnType<typeof vi.fn>;
  updateTicketTiers: ReturnType<typeof vi.fn>;
};
const EVENT = { id: 5, title: 'Jazz Night', status: 'draft', venue_name: 'Arena' };
const TIER = { id: 11, name: 'Regular', description: '', price: 1000, quantity: 50, sold_count: 0 };

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/organizer/events/:eventId/ticketing', element: <TicketTierManagementPage /> },
      { path: '/organizer/events/:eventId/pricing', element: <div>Pricing Page</div> },
    ],
    { initialEntries: ['/organizer/events/5/ticketing'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function makeDirtyAndLeave() {
  const name = await screen.findByDisplayValue('Regular');
  fireEvent.change(name, { target: { value: 'Regular Plus' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('link', { name: /Pricing/ }));
  });
  expect(await screen.findByText(/You have unsaved ticket tier changes/)).toBeTruthy();
}

describe('Step 251 ticket tiers wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedService.getTicketTiers.mockResolvedValue({ event: EVENT, tiers: [TIER] });
    mockedService.updateTicketTiers.mockResolvedValue({});
  });

  it('Cancel stays on ticketing tab', async () => {
    const router = renderPage();
    await makeDirtyAndLeave();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(router.state.location.pathname).toBe('/organizer/events/5/ticketing');
    expect(screen.queryByText(/You have unsaved ticket tier changes/)).toBeNull();
  });

  it('Discard navigates away without saving', async () => {
    const router = renderPage();
    await makeDirtyAndLeave();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard' })); });
    expect(await screen.findByText('Pricing Page')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/organizer/events/5/pricing');
    expect(mockedService.updateTicketTiers).not.toHaveBeenCalled();
  });

  it('Save saves, toasts success, then navigates', async () => {
    const router = renderPage();
    await makeDirtyAndLeave();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(mockedService.updateTicketTiers).toHaveBeenCalledTimes(1));
    expect(showToast).toHaveBeenCalledWith(
      'Ticket tiers saved', 'Ticket tiers updated successfully!', 'success',
    );
    expect(await screen.findByText('Pricing Page')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/organizer/events/5/pricing');
  });

  it('Save failure shows error toast and stays on the form', async () => {
    mockedService.updateTicketTiers.mockRejectedValue({
      response: { status: 500, data: { message: 'Boom' } },
    });
    const router = renderPage();
    await makeDirtyAndLeave();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Save failed', 'Server error. Please try again later.', 'error'));
    expect(router.state.location.pathname).toBe('/organizer/events/5/ticketing');
    expect(screen.getByDisplayValue('Regular Plus')).toBeTruthy();
  });
});
