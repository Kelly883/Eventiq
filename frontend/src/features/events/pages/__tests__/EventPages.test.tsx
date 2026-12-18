import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX pages
import EventCreatePage from '../EventCreatePage';
// @ts-expect-error plain JSX pages
import EventEditPage from '../EventEditPage';
// @ts-expect-error plain JSX pages
import OrganizerEventOverviewPage from '../OrganizerEventOverviewPage';
// @ts-expect-error plain JSX layout
import OrganizerEventLayout from '../../components/OrganizerEventLayout';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
};

const DRAFT_EVENT = {
  id: 5,
  title: 'Jazz Night',
  description: 'Live jazz',
  category: 'concert',
  status: 'draft',
  raw_status: 'draft',
  start_datetime: '2027-01-10T18:00:00.000Z',
  end_datetime: '2027-01-10T22:00:00.000Z',
  venue_name: 'Main Arena',
  venue_address: '1 Street',
  capacity: 100,
  is_public: true,
  ticket_tiers: [
    { id: 11, name: 'Regular', price: 1000, quantity: 50, sold_count: 3 },
    { id: 12, name: 'VIP', price: 5000, quantity: 20, sold_count: 0 },
  ],
};

function renderEdit(event: any = DRAFT_EVENT) {
  return render(
    <MemoryRouter initialEntries={['/organizer/events/5/edit']}>
      <Routes>
        <Route path="/organizer/events/:eventId" element={<Outlet context={{ event }} />}>
          <Route path="edit" element={<EventEditPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('EventCreatePage free-tier validation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks blank/0 price and blank quantity, then publishes with real values', async () => {
    mockedApi.post.mockResolvedValue({ data: { data: { id: 9 } } });
    const { container } = render(
      <MemoryRouter>
        <EventCreatePage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByPlaceholderText('e.g. Summer Concert 2025'), {
      target: { value: 'Gig' },
    });
    fireEvent.change(container.querySelector('input[name="startDate"]')!, {
      target: { value: '2027-01-10' },
    });
    fireEvent.change(container.querySelector('input[name="startTime"]')!, {
      target: { value: '18:00' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. 500'), { target: { value: '100' } });

    // Blank price + quantity: clear validation, nothing sent.
    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    expect(await screen.findByText(/free tiers are not supported/)).toBeTruthy();
    expect(screen.getByText('Quantity must be greater than 0')).toBeTruthy();
    expect(mockedApi.post).not.toHaveBeenCalled();

    // Price 0 is still a free tier.
    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '0' } });
    fireEvent.change(screen.getByPlaceholderText('100'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    expect(await screen.findByText(/free tiers are not supported/)).toBeTruthy();
    expect(mockedApi.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(1));
    const [url, payload] = mockedApi.post.mock.calls[0];
    expect(url).toBe('/organizer/events');
    expect(payload.status).toBe('published');
    expect(payload.ticketTiers).toEqual([{ name: 'Regular', price: 2500, quantity: 10 }]);
  });
});

describe('EventEditPage status + tier stock/delete flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.patch.mockResolvedValue({ data: { data: DRAFT_EVENT } });
  });

  it('publishes via the status control and blank quantity keeps current stock', async () => {
    renderEdit();
    const status = await screen.findByLabelText('Status');
    expect((status as HTMLSelectElement).value).toBe('draft');
    fireEvent.change(status, { target: { value: 'published' } });

    const quantities = screen.getAllByPlaceholderText('Leave blank to keep current stock');
    fireEvent.change(quantities[0], { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledTimes(1));
    const [url, payload] = mockedApi.patch.mock.calls[0];
    expect(url).toBe('/organizer/events/5');
    expect(payload.status).toBe('published');
    expect(payload.confirm_delete_sold_tiers).toBe(false);
    expect(payload.ticketTiers[0]).toEqual({ id: 11, name: 'Regular', price: 1000 });
    expect(payload.ticketTiers[0]).not.toHaveProperty('quantity');
    expect(payload.ticketTiers[1].quantity).toBe(20);
  });

  it('deleting a sold tier confirms and sends confirm_delete_sold_tiers', async () => {
    const confirm = vi.fn(() => true);
    window.confirm = confirm;
    renderEdit();
    await screen.findByLabelText('Status');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/3 ticket\(s\) already sold/));

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledTimes(1));
    const payload = mockedApi.patch.mock.calls[0][1];
    expect(payload.confirm_delete_sold_tiers).toBe(true);
    expect(payload.ticketTiers).toHaveLength(1);
    expect(payload.ticketTiers[0].id).toBe(12);
  });

  it('layout status change syncs status without wiping unsaved edits', async () => {
    const tree = (event: any) => (
      <MemoryRouter initialEntries={['/organizer/events/5/edit']}>
        <Routes>
          <Route path="/organizer/events/:eventId" element={<Outlet context={{ event }} />}>
            <Route path="edit" element={<EventEditPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(tree(DRAFT_EVENT));
    await screen.findByLabelText('Status');
    fireEvent.change(screen.getByDisplayValue('Jazz Night'), {
      target: { value: 'Jazz Night (edited)' },
    });
    // Layout Publish button replaced the event object with published/live.
    rerender(tree({ ...DRAFT_EVENT, status: 'live', raw_status: 'published' }));
    expect(screen.getByDisplayValue('Jazz Night (edited)')).toBeTruthy();
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('published');
  });

  it('blocks saving a blank tier price instead of coercing it to 0', async () => {
    renderEdit();
    await screen.findByLabelText('Status');
    fireEvent.change(screen.getAllByPlaceholderText('25.00')[0], { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText(/free tiers are not supported/)).toBeTruthy();
    expect(mockedApi.patch).not.toHaveBeenCalled();
  });
});

describe('OrganizerEventLayout + overview publish/unpublish', () => {
  beforeEach(() => vi.clearAllMocks());

  it('publishes a draft sending status=published, then unpublishes to draft', async () => {
    window.confirm = vi.fn(() => true);
    mockedApi.get.mockResolvedValue({ data: { data: DRAFT_EVENT } });
    mockedApi.patch
      .mockResolvedValueOnce({
        data: { data: { ...DRAFT_EVENT, status: 'live', raw_status: 'published' } },
      })
      .mockResolvedValueOnce({ data: { data: DRAFT_EVENT } });

    render(
      <MemoryRouter initialEntries={['/organizer/events/5']}>
        <Routes>
          <Route path="/organizer/events/:eventId" element={<OrganizerEventLayout />}>
            <Route index element={<OrganizerEventOverviewPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    const publishButtons = await screen.findAllByRole('button', { name: 'Publish event' });
    expect(publishButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(publishButtons[0]);
    await waitFor(() =>
      expect(mockedApi.patch).toHaveBeenCalledWith('/organizer/events/5', { status: 'published' }),
    );

    const unpublishButtons = await screen.findAllByRole('button', { name: 'Unpublish' });
    fireEvent.click(unpublishButtons[0]);
    await waitFor(() =>
      expect(mockedApi.patch).toHaveBeenCalledWith('/organizer/events/5', { status: 'draft' }),
    );
  });
});
