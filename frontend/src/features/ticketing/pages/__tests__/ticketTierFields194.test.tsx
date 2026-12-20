import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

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
vi.mock('../../hooks/useUnsavedChangesBlocker', () => ({
  useUnsavedChangesBlocker: vi.fn(),
}));

import { ticketingService } from '../../services/ticketingService';
// @ts-expect-error plain JSX page
import TicketTierManagementPage from '../TicketTierManagementPage';

const svc = ticketingService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const EVENT = { id: 5, title: 'Jazz Night', status: 'draft' };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/organizer/events/5/ticketing']}>
      <Routes>
        <Route path="/organizer/events/:eventId/ticketing" element={<TicketTierManagementPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('step194 tier fields', () => {
  beforeEach(() => vi.clearAllMocks());

  it('early-bird/sales/max-per-customer/image fields are editable and saved', async () => {
    svc.getTicketTiers.mockResolvedValue({
      event: EVENT,
      tiers: [{
        id: 11, name: 'Regular', description: '', price: 5000, quantity: 100,
        sold_count: 0, early_bird_price: 4000,
        early_bird_end_date: '2027-01-01T00:00:00Z',
        sales_start_date: '2026-12-01T00:00:00Z',
        sales_end_date: '2027-02-01T00:00:00Z',
        max_per_customer: 4, tier_image_url: 'https://img.example/t.png',
      }],
    });
    renderPage();
    const earlyBird = await screen.findByLabelText(/early bird price/i);
    expect((earlyBird as HTMLInputElement).value).toBe('4000');
    expect((screen.getByLabelText(/max tickets per customer/i) as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText(/tier image url/i) as HTMLInputElement).value)
      .toBe('https://img.example/t.png');

    fireEvent.change(screen.getByLabelText(/max tickets per customer/i), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(svc.updateTicketTiers).toHaveBeenCalled());
    const [, tiers] = svc.updateTicketTiers.mock.calls[0];
    expect(String(tiers[0].max_per_customer)).toBe('6');
    expect(String(tiers[0].early_bird_price)).toBe('4000');
  });

  it('early bird >= regular price is blocked client-side', async () => {
    svc.getTicketTiers.mockResolvedValue({
      event: EVENT,
      tiers: [{
        id: 11, name: 'Regular', description: '', price: 5000, quantity: 100,
        sold_count: 0, early_bird_price: null, early_bird_end_date: null,
      }],
    });
    renderPage();
    fireEvent.change(await screen.findByLabelText(/early bird price/i),
      { target: { value: '6000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText(/early bird price must be less/i)).toBeInTheDocument();
    expect(svc.updateTicketTiers).not.toHaveBeenCalled();
  });
});
