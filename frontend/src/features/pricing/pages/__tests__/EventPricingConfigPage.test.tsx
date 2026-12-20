import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';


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
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../services/pricingService', () => ({
  pricingService: {
    getPricingWindows: vi.fn(),
    createPricingWindow: vi.fn(async () => ({})),
    updatePricingWindow: vi.fn(async () => ({})),
    deletePricingWindow: vi.fn(async () => ({})),
    restorePricingWindow: vi.fn(async () => ({})),
    getPricingPreview: vi.fn(),
  },
}));

import { showToast } from '../../../../lib/api';
// @ts-expect-error plain JS service
import { pricingService } from '../../services/pricingService';
// @ts-expect-error plain JSX pages
import EventPricingConfigPage from '../EventPricingConfigPage';
// @ts-expect-error plain JSX pages
import PricingPreviewPage from '../PricingPreviewPage';

const mockedService = pricingService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const mockedToast = showToast as unknown as ReturnType<typeof vi.fn>;

const EVENT = {
  id: 5,
  title: 'Jazz Night',
  status: 'published',
  venue_name: 'Arena',
  start_date: '2027-01-01T19:00:00+01:00',
  ticket_tiers: [
    {
      id: 7,
      name: 'Regular',
      price: 5000,
      currency: 'NGN',
      early_bird_price: 4000,
      early_bird_end_date: '2999-01-01T00:00:00Z',
    },
  ],
};

const day = 24 * 60 * 60 * 1000;
const LIVE_WINDOW = {
  id: 11,
  window_name: 'Flash Sale',
  ticket_category_id: 7,
  price: 3000,
  quantity_limit: 100,
  quantity_sold: 12,
  priority: 2,
  is_active: true,
  is_currently_active: true,
  start_date_time: new Date(Date.now() - day).toISOString(),
  end_date_time: new Date(Date.now() + day).toISOString(),
};

function renderPricing(initialEntry = '/organizer/events/5/pricing') {
  const router = createMemoryRouter(
    [
      {
        path: '/organizer/events/:eventId',
        element: <Outlet context={{ event: EVENT, eventId: '5' }} />,
        children: [
          { index: true, element: <div>Event Overview</div> },
          {
            path: 'pricing',
            element: <EventPricingConfigPage />,
            children: [{ path: 'preview', element: <PricingPreviewPage /> }],
          },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('EventPricingConfigPage + preview route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedService.getPricingWindows.mockResolvedValue({ windows: [], total: 0 });
    mockedService.getPricingPreview.mockResolvedValue({ windows: [LIVE_WINDOW], tiers: [] });
    mockedService.createPricingWindow.mockResolvedValue({});
    mockedService.updatePricingWindow.mockResolvedValue({});
  });

  it('preview deep-links: real window fields, status, effective price and precedence', async () => {
    renderPricing('/organizer/events/5/pricing/preview');

    // Modal over config: config page is mounted underneath.
    expect(await screen.findByRole('dialog', { name: 'Pricing preview' })).toBeTruthy();
    expect(screen.getByText('Pricing Configuration')).toBeTruthy();

    // Real API field names (window_name / is_currently_active), not w.name/status.
    expect((await screen.findAllByText('Flash Sale')).length).toBeGreaterThan(0);
    expect(screen.getByText('Live now')).toBeTruthy();
    expect(screen.getByText(/Sold: 12 \/ 100/)).toBeTruthy();

    // Effective price: live window (3,000) beats early-bird (4,000) and base (5,000).
    expect(screen.getAllByText(/3,000/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Pricing window')).toBeTruthy();
    expect(screen.getByText(/overrides the other prices/)).toBeTruthy();
    expect(screen.getByText(/an active pricing window inside its dates wins first/)).toBeTruthy();
    expect(mockedService.getPricingPreview).toHaveBeenCalledWith('5');
  });

  it('closing the preview returns to the config page; browser back does too', async () => {
    const router = renderPricing('/organizer/events/5/pricing');
    await screen.findByText('No pricing windows yet');

    fireEvent.click(screen.getAllByRole('link', { name: /Preview/ })[0]);
    expect(await screen.findByRole('dialog', { name: 'Pricing preview' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/organizer/events/5/pricing/preview');

    // Browser back closes the preview and returns to config.
    await router.navigate(-1);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Pricing preview' })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe('/organizer/events/5/pricing');

    // Reopen and close via the explicit button (cold deep-link path).
    fireEvent.click(screen.getAllByRole('link', { name: /Preview/ })[0]);
    expect(await screen.findByRole('dialog', { name: 'Pricing preview' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '← Back to Pricing Config' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Pricing preview' })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe('/organizer/events/5/pricing');
  });

  it('windows fetch failure surfaces an error with retry, not an empty state', async () => {
    mockedService.getPricingWindows
      .mockRejectedValueOnce({
        response: { status: 500, data: { message: 'Pricing service unavailable' } },
      })
      .mockResolvedValue({ windows: [], total: 0 });
    renderPricing();

    expect(await screen.findByText('Could not load pricing windows')).toBeTruthy();
    expect(screen.getByText('Pricing service unavailable')).toBeTruthy();
    expect(screen.queryByText('No pricing windows yet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No pricing windows yet')).toBeTruthy();
  });

  it('preview fetch failure surfaces an error with retry', async () => {
    mockedService.getPricingPreview
      .mockRejectedValueOnce({ response: { status: 500, data: { message: 'Preview boom' } } })
      .mockResolvedValue({ windows: [LIVE_WINDOW], tiers: [] });
    renderPricing('/organizer/events/5/pricing/preview');

    expect(await screen.findByText('Could not load pricing preview')).toBeTruthy();
    expect(screen.queryByText('No pricing windows configured')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect((await screen.findAllByText('Flash Sale')).length).toBeGreaterThan(0);
  });

  it('rejects a free (zero) price client-side, then sends ISO-with-offset datetimes', async () => {
    renderPricing();
    await screen.findByText('No pricing windows yet');
    fireEvent.click(screen.getByRole('button', { name: '+ Add Pricing Window' }));

    fireEvent.change(screen.getByLabelText('Window Name *'), { target: { value: 'Flash' } });
    fireEvent.change(screen.getByLabelText('Ticket Tier *'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Start *'), {
      target: { value: '2027-01-10T10:00' },
    });
    fireEvent.change(screen.getByLabelText('End *'), {
      target: { value: '2027-01-12T10:00' },
    });
    fireEvent.change(screen.getByLabelText('Price (NGN) *'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Window' }));

    expect(await screen.findByText(/Price must be greater than 0/)).toBeTruthy();
    expect(mockedService.createPricingWindow).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Price (NGN) *'), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Window' }));

    await waitFor(() => expect(mockedService.createPricingWindow).toHaveBeenCalledTimes(1));
    const [eventId, payload] = mockedService.createPricingWindow.mock.calls[0];
    expect(eventId).toBe('5');
    expect(payload).toMatchObject({
      window_name: 'Flash',
      ticket_category_id: 7,
      price: 2500,
      is_active: true,
    });
    expect(payload.start_date_time).toMatch(/^2027-01-10T10:00:00[+-]\d{2}:\d{2}$/);
    expect(payload.end_date_time).toMatch(/^2027-01-12T10:00:00[+-]\d{2}:\d{2}$/);
  });

  it('maps a 422 response onto fields with a human toast, never raw JSON', async () => {
    mockedService.createPricingWindow.mockRejectedValue({
      response: {
        status: 422,
        data: {
          message: 'The given data was invalid.',
          errors: { price: ['The price must be greater than 0.'] },
        },
      },
    });
    renderPricing();
    await screen.findByText('No pricing windows yet');
    fireEvent.click(screen.getByRole('button', { name: '+ Add Pricing Window' }));
    fireEvent.change(screen.getByLabelText('Window Name *'), { target: { value: 'Flash' } });
    fireEvent.change(screen.getByLabelText('Ticket Tier *'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Start *'), { target: { value: '2027-01-10T10:00' } });
    fireEvent.change(screen.getByLabelText('End *'), { target: { value: '2027-01-12T10:00' } });
    fireEvent.change(screen.getByLabelText('Price (NGN) *'), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Window' }));

    expect(await screen.findByText('The price must be greater than 0.')).toBeTruthy();
    const toastArgs = mockedToast.mock.calls.map((c) => c.join(' ')).join(' ');
    expect(toastArgs).toContain('The price must be greater than 0.');
    expect(toastArgs).not.toContain('{"price"');
  });

  it('edit pre-fills the form and saves; deactivate sends a full inactive payload', async () => {
    mockedService.getPricingWindows.mockResolvedValue({ windows: [LIVE_WINDOW], total: 1 });
    renderPricing();
    expect(await screen.findByText('Flash Sale')).toBeTruthy();
    expect(screen.getByText('Live now')).toBeTruthy();
    expect(screen.getByText('Showing 1 of 1 pricing window')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(mockedService.updatePricingWindow).toHaveBeenCalledTimes(1));
    const [, windowId, deactivatePayload] = mockedService.updatePricingWindow.mock.calls[0];
    expect(windowId).toBe(11);
    expect(deactivatePayload).toMatchObject({
      window_name: 'Flash Sale',
      ticket_category_id: 7,
      price: 3000,
      is_active: false,
    });
    expect(deactivatePayload.start_date_time).toMatch(/[+-]\d{2}:\d{2}$/);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Flash Sale')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Price (NGN) *'), { target: { value: '2800' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(mockedService.updatePricingWindow).toHaveBeenCalledTimes(2));
    expect(mockedService.updatePricingWindow.mock.calls[1][2]).toMatchObject({
      window_name: 'Flash Sale',
      price: 2800,
      is_active: true,
    });
  });

  it('restore is offered for a soft-deleted window', async () => {
    const deleted = { ...LIVE_WINDOW, deleted_at: new Date().toISOString() };
    mockedService.getPricingWindows.mockResolvedValue({ windows: [deleted], total: 1 });
    mockedService.restorePricingWindow = vi.fn(async () => ({}));
    renderPricing();

    expect(await screen.findByText('Deleted')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(mockedService.restorePricingWindow).toHaveBeenCalledWith('5', 11),
    );
  });
  it('step 252: 403 shows Access Denied with back link, no retry', async () => {
    mockedService.getPricingWindows.mockRejectedValue({
      response: { status: 403, data: { message: 'Forbidden' } },
    });
    renderPricing();
    expect(await screen.findByText('Access Denied')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Events/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('step 252: 404 shows Event not found with back link', async () => {
    mockedService.getPricingWindows.mockRejectedValue({
      response: { status: 404, data: {} },
    });
    renderPricing();
    expect(await screen.findByText('Event not found')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Events/ })).toBeTruthy();
  });

  it('step 252: saving shows Pricing updated toast', async () => {
    renderPricing();
    await screen.findByText('No pricing windows yet');
    fireEvent.click(screen.getByRole('button', { name: '+ Add Pricing Window' }));
    fireEvent.change(screen.getByLabelText('Window Name *'), { target: { value: 'Flash' } });
    fireEvent.change(screen.getByLabelText('Ticket Tier *'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Start *'), { target: { value: '2027-01-10T10:00' } });
    fireEvent.change(screen.getByLabelText('End *'), { target: { value: '2027-01-12T10:00' } });
    fireEvent.change(screen.getByLabelText('Price (NGN) *'), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Window' }));
    await waitFor(() =>
      expect(mockedToast).toHaveBeenCalledWith(
        'Pricing updated', expect.any(String), 'success',
      ),
    );
  });

});
