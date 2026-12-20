import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';

class TestRequest {
  url: string; signal?: AbortSignal; method: string;
  constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
    this.url = String(input); this.signal = init.signal ?? undefined; this.method = init.method ?? 'GET';
  }
}
globalThis.Request = TestRequest as unknown as typeof Request;

const mocks = vi.hoisted(() => ({
  getPricingWindows: vi.fn(), createPricingWindow: vi.fn(), updatePricingWindow: vi.fn(),
  deletePricingWindow: vi.fn(), restorePricingWindow: vi.fn(), getPricingPreview: vi.fn(),
  showToast: vi.fn(), showToastWithAction: vi.fn(),
}));
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('../../services/pricingService', () => ({
  pricingService: {
    getPricingWindows: mocks.getPricingWindows,
    createPricingWindow: mocks.createPricingWindow,
    updatePricingWindow: mocks.updatePricingWindow,
    deletePricingWindow: mocks.deletePricingWindow,
    restorePricingWindow: mocks.restorePricingWindow,
    getPricingPreview: mocks.getPricingPreview,
  },
}));

// @ts-ignore JSX pages
import EventPricingConfigPage from '../EventPricingConfigPage';
// @ts-ignore JSX pages
import PricingPreviewPage from '../PricingPreviewPage';
// @ts-ignore JSX component
import TimelineVisualization from '../../components/TimelineVisualization';
// @ts-ignore plain JS utils
import { validateWindowForm } from '../../utils';

const EVENT = {
  id: 5, title: 'Jazz Night', status: 'published', venue_name: 'Arena',
  start_datetime: '2027-06-01T19:00:00+01:00', end_datetime: '2027-06-01T23:00:00+01:00',
  ticket_tiers: [{ id: 7, name: 'Regular', price: 5000, currency: 'NGN' }],
};
const day = 24 * 60 * 60 * 1000;
const WINDOW = {
  id: 11, window_name: 'Flash Sale', ticket_category_id: 7, price: 3000,
  quantity_limit: 100, quantity_sold: 12, priority: 2, is_active: true,
  is_currently_active: true,
  start_date_time: new Date(Date.now() - day).toISOString(),
  end_date_time: new Date(Date.now() + day).toISOString(),
};
const err = (status: number, data: any = {}) => ({ response: { status, data } });

function renderPricing(initialEntry = '/organizer/events/5/pricing') {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <div>Login page</div> },
      {
        path: '/organizer/events/:eventId',
        element: <Outlet context={{ event: EVENT, eventId: '5' }} />,
        children: [{
          path: 'pricing',
          element: <EventPricingConfigPage />,
          children: [{ path: 'preview', element: <PricingPreviewPage /> }],
        }],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  const result = render(<RouterProvider router={router} />);
  return { ...result, router };
}

async function openAndFillCreateForm() {
  await screen.findByText(/no pricing windows yet|pricing windows/i);
  fireEvent.click(screen.getByRole('button', { name: /add pricing window/i }));
  fireEvent.change(screen.getByLabelText(/window name/i), { target: { value: 'Early Bird' } });
  fireEvent.change(screen.getByLabelText(/ticket tier/i), { target: { value: '7' } });
  fireEvent.change(screen.getByLabelText(/^start/i), { target: { value: '2027-05-01T10:00' } });
  fireEvent.change(screen.getByLabelText(/^end/i), { target: { value: '2027-05-20T10:00' } });
  fireEvent.change(screen.getByLabelText(/price \(ngn\)/i), { target: { value: '3000' } });
}

describe('PRD 308 pricing error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPricingWindows.mockResolvedValue({ windows: [], total: 0 });
    mocks.getPricingPreview.mockResolvedValue({ windows: [WINDOW], tiers: [] });
    mocks.createPricingWindow.mockResolvedValue({});
    mocks.updatePricingWindow.mockResolvedValue({});
    mocks.deletePricingWindow.mockResolvedValue({});
  });

  it('client validation messages match the spec', () => {
    const base = {
      window_name: 'EB', ticket_category_id: '7', start_date_time: '2027-05-01T10:00',
      end_date_time: '2027-05-20T10:00', price: '3000', quantity_limit: '', priority: '0', is_active: true,
    };
    expect(validateWindowForm({ ...base, window_name: '' }).window_name)
      .toMatch(/window name is required/i);
    expect(validateWindowForm({ ...base, window_name: 'x'.repeat(101) }).window_name)
      .toMatch(/100 characters or less/i);
    expect(validateWindowForm({ ...base, start_date_time: '' }).start_date_time)
      .toMatch(/start date and time are required/i);
    expect(validateWindowForm({ ...base, end_date_time: '' }).end_date_time)
      .toMatch(/end date and time are required/i);
    expect(validateWindowForm({ ...base, end_date_time: '2027-04-01T10:00' }).end_date_time)
      .toMatch(/start date must be before end date/i);
    expect(validateWindowForm({ ...base, price: '' }).price).toMatch(/price is required/i);
    expect(validateWindowForm({ ...base, price: '0' }).price)
      .toMatch(/price must be greater than 0/i);
    expect(validateWindowForm({ ...base, quantity_limit: '0' }).quantity_limit)
      .toMatch(/quantity limit must be greater than 0/i);
    const overlap = validateWindowForm(base, {
      existingWindows: [{
        id: 9, window_name: 'Other', ticket_category_id: 7, is_active: true,
        start_date_time: '2027-05-10T10:00:00Z', end_date_time: '2027-05-25T10:00:00Z',
      }],
    });
    expect(Object.values(overlap).join(' ')).toMatch(/overlaps with an existing window/i);
    const pastEvent = validateWindowForm(
      { ...base, end_date_time: '2027-06-02T10:00' },
      { eventEnd: '2027-06-01T23:00:00+01:00' });
    expect(pastEvent.end_date_time).toMatch(/window must end before the event ends/i);
  });

  it('load 429/500 show friendly banner with Retry, no raw text; 401 goes to login', async () => {
    mocks.getPricingWindows.mockRejectedValue(err(429, { message: 'Too Many Attempts.' }));
    const { unmount } = renderPricing();
    expect(await screen.findByText(/too many requests, please wait a moment/i)).toBeInTheDocument();
    unmount();

    mocks.getPricingWindows.mockRejectedValue(err(500, { message: 'SQLSTATE boom' }));
    const second = renderPricing();
    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    second.unmount();

    mocks.getPricingWindows.mockRejectedValue(err(401));
    renderPricing();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('create network failure: notification with Retry, form stays open with data', async () => {
    mocks.createPricingWindow
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({});
    renderPricing();
    await openAndFillCreateForm();
    fireEvent.click(screen.getByRole('button', { name: /create window/i }));
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/unable to connect|check your internet/i),
      'error', 'Retry', expect.any(Function)));
    expect(screen.getByLabelText(/window name/i)).toHaveValue('Early Bird');
    const retry = mocks.showToastWithAction.mock.calls[mocks.showToastWithAction.mock.calls.length - 1][4];
    retry();
    await waitFor(() => expect(mocks.createPricingWindow).toHaveBeenCalledTimes(2));
  });

  it.each([
    [403, /don't have permission to modify this event/i],
    [404, /event or pricing window not found/i],
    [409, /overlaps with an existing window/i],
    [429, /too many requests, please wait a moment/i],
    [500, /something went wrong, please try again/i],
  ])('create %s maps to the spec message', async (status, pattern) => {
    mocks.createPricingWindow.mockRejectedValue(err(status, { message: 'SQLSTATE raw' }));
    renderPricing();
    await openAndFillCreateForm();
    fireEvent.click(screen.getByRole('button', { name: /create window/i }));
    await waitFor(() => {
      const calls = [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls];
      expect(calls.some((c) => pattern.test(String(c[1])))).toBe(true);
      expect(calls.some((c) => /SQLSTATE/.test(String(c[1])))).toBe(false);
    });
    // Form stays open so the organizer can fix/retry.
    expect(screen.getByLabelText(/window name/i)).toHaveValue('Early Bird');
  });

  it('delete failure keeps the window in the list with a friendly notification', async () => {
    mocks.getPricingWindows.mockResolvedValue({ windows: [WINDOW], total: 1 });
    mocks.deletePricingWindow.mockRejectedValue(new Error('Network Error'));
    window.confirm = vi.fn(() => true);
    renderPricing();
    expect((await screen.findAllByText('Flash Sale')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      const calls = [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls];
      expect(calls.some((c) => /unable to connect|check your internet/i.test(String(c[1])))).toBe(true);
    });
    expect(screen.getAllByText('Flash Sale').length).toBeGreaterThan(0);
  });

  it('preview network failure shows Unable to load preview with Close; 403 is Access Denied', async () => {
    mocks.getPricingPreview.mockRejectedValue(new Error('Network Error'));
    const { unmount } = renderPricing('/organizer/events/5/pricing/preview');
    expect(await screen.findByText(/unable to load preview/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^close$/i }).length).toBeGreaterThan(1);
    unmount();

    mocks.getPricingPreview.mockRejectedValue(err(403, { message: 'raw' }));
    renderPricing('/organizer/events/5/pricing/preview');
    expect(await screen.findByText(/access denied/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^close$/i }).length).toBeGreaterThan(1);
  });

  it('timeline with malformed data shows a placeholder instead of crashing', () => {
    render(<TimelineVisualization windows={[null, { id: 1 }, { start_date_time: 'junk' }] as any} />);
    expect(screen.getByText(/no pricing windows to plot/i)).toBeInTheDocument();
  });
});
