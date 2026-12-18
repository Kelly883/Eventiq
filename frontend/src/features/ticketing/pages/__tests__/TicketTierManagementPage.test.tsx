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

const mockedService = ticketingService as unknown as {
  getTicketTiers: ReturnType<typeof vi.fn>;
  updateTicketTiers: ReturnType<typeof vi.fn>;
};

const EVENT = { id: 5, title: 'Jazz Night', status: 'draft', venue_name: 'Arena' };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/organizer/events/5/ticketing']}>
      <Routes>
        <Route path="/organizer/events/:eventId/ticketing" element={<TicketTierManagementPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TicketTierManagementPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('new tier defaults to published and description is optional', async () => {
    mockedService.getTicketTiers.mockResolvedValue({ event: EVENT, tiers: [] });
    renderPage();
    await screen.findByText('No ticket tiers yet');
    fireEvent.click(screen.getAllByRole('button', { name: '+ Add Tier' })[0]);

    expect(screen.getByText('Description (optional)')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('e.g. Regular, VIP, Early Bird'), {
      target: { value: 'Regular' },
    });
    fireEvent.change(screen.getByPlaceholderText('2500'), { target: { value: '2500' } });
    fireEvent.change(screen.getByPlaceholderText('100'), { target: { value: '100' } });
    // Description deliberately left blank.

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockedService.updateTicketTiers).toHaveBeenCalledTimes(1));
    const [, tiers, options] = mockedService.updateTicketTiers.mock.calls[0];
    expect(tiers).toHaveLength(1);
    expect(tiers[0]).toMatchObject({
      name: 'Regular',
      description: '',
      price: '2500',
      quantity: '100',
      status: 'published',
    });
    expect(options).toEqual({ confirmDeleteSoldTiers: false });
  });

  it('deletedSoldTier confirmation resets after a save', async () => {
    const soldTier = {
      id: 11, name: 'Regular', description: 'GA', price: 1000, quantity: 50, sold_count: 3,
    };
    const keepTier = {
      id: 12, name: 'VIP', description: 'Lounge', price: 5000, quantity: 20, sold_count: 0,
    };
    mockedService.getTicketTiers
      .mockResolvedValueOnce({ event: EVENT, tiers: [soldTier, keepTier] })
      .mockResolvedValue({ event: EVENT, tiers: [keepTier] });
    window.confirm = vi.fn(() => true);

    renderPage();
    await screen.findByDisplayValue('Regular');
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringMatching(/3 ticket\(s\) already sold/),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockedService.updateTicketTiers).toHaveBeenCalledTimes(1));
    expect(mockedService.updateTicketTiers.mock.calls[0][2]).toEqual({
      confirmDeleteSoldTiers: true,
    });

    // Post-save refresh: an unrelated edit must not reuse the stale
    // sold-tier deletion confirmation.
    const vipName = await screen.findByDisplayValue('VIP');
    fireEvent.change(vipName, { target: { value: 'VIP Plus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mockedService.updateTicketTiers).toHaveBeenCalledTimes(2));
    expect(mockedService.updateTicketTiers.mock.calls[1][2]).toEqual({
      confirmDeleteSoldTiers: false,
    });
  });
});
