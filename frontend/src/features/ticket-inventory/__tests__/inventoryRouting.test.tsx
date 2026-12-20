import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ useInventoryData: vi.fn() }));
vi.mock('../hooks/useInventoryData', () => ({ useInventoryData: mocks.useInventoryData }));
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn(), patch: vi.fn() }, showToast: vi.fn(), showToastWithAction: vi.fn() }));

// @ts-ignore JSX component
import TicketInventoryDashboardPage from '../pages/TicketInventoryDashboardPage';
import appSource from '../../../App.jsx?raw';

const tiers = [{
  tierId: '7', tierName: 'General', totalAllocated: 100, totalSold: 40, totalAvailable: 60,
  pricingWindows: [],
}];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/organizer/events/:eventId/inventory" element={<TicketInventoryDashboardPage />} />
        <Route path="/organizer/events/:eventId/inventory/adjust" element={<TicketInventoryDashboardPage initialAdjustOpen />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('inventory routing (step 109)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useInventoryData.mockReturnValue({
      summary: { totalCapacity: 100, totalSold: 40, totalAvailable: 60, utilizationPercentage: 40, lowStockTierCount: 0 },
      tiers, loading: false, error: null, status: 200, refetch: vi.fn(),
    });
  });

  it('registers both inventory routes inside the organizer event subtree', () => {
    const src = appSource as string;
    expect(src).toContain('<Route path="inventory" element={<TicketInventoryDashboardPage />} />');
    expect(src).toContain('<Route path="inventory/adjust" element={<TicketInventoryDashboardPage initialAdjustOpen />} />');
    // Nested under the organizer-guarded event layout route.
    const parent = src.indexOf('path="/organizer/events/:eventId"');
    expect(parent).toBeGreaterThan(-1);
    expect(src.indexOf('path="inventory/adjust"')).toBeGreaterThan(parent);
    expect(src.slice(parent, parent + 200)).toContain('requiredRole="organizer"');
  });

  it('dashboard fetches summary+detail and does not auto-open the modal', () => {
    renderAt('/organizer/events/42/inventory');
    expect(mocks.useInventoryData).toHaveBeenCalledWith('42');
    expect(screen.getByText('Ticket Inventory')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /adjust inventory/i })).toBeNull();
  });

  it('direct /adjust route opens the modal; closing returns to dashboard', async () => {
    renderAt('/organizer/events/42/inventory/adjust');
    expect(await screen.findByRole('dialog', { name: /adjust inventory/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog', { name: /adjust inventory/i })).toBeNull();
    expect(screen.getByText('Ticket Inventory')).toBeTruthy();
  });

  it('403 from the API renders Access Denied, not inventory', () => {
    mocks.useInventoryData.mockReturnValue({
      summary: null, tiers: [], loading: false, error: 'forbidden', status: 403, refetch: vi.fn(),
    });
    renderAt('/organizer/events/42/inventory');
    expect(screen.getByText(/Access Denied — only event organizers can manage inventory/)).toBeTruthy();
    expect(screen.queryByText('Detailed Inventory')).toBeNull();
  });
  it('step 253: breadcrumb Events > event name > Inventory', () => {
    render(
      <MemoryRouter initialEntries={['/organizer/events/42/inventory']}>
        <Routes>
          <Route path="/organizer/events/:eventId" element={<Outlet context={{ event: { id: 42, title: 'Jazz Night' }, eventId: '42' }} />}>
            <Route path="inventory" element={<TicketInventoryDashboardPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const crumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumb.textContent).toContain('Events');
    expect(crumb.textContent).toContain('Jazz Night');
    expect(crumb.textContent).toContain('Inventory');
    expect(screen.getByRole('link', { name: 'Jazz Night' }).getAttribute('href'))
      .toBe('/organizer/events/42');
    expect(screen.getByRole('link', { name: 'Events' }).getAttribute('href'))
      .toBe('/organizer/events');
  });

});
