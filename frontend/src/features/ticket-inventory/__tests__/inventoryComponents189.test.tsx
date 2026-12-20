import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, patch: mocks.patch },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JSX components
import InventorySummaryCard from '../components/InventorySummaryCard';
// @ts-ignore
import LowStockAlert from '../components/LowStockAlert';
// @ts-ignore
import InventoryTable from '../components/InventoryTable';
// @ts-ignore
import InventoryExportButton from '../components/InventoryExportButton';
// @ts-ignore
import InventoryAuditLog from '../components/InventoryAuditLog';
// @ts-ignore
import AdjustInventoryForm from '../components/AdjustInventoryForm';

const tiers = [
  { tierId: 2, tierName: 'VIP', basePrice: 50, totalAllocated: 20, totalSold: 18, totalAvailable: 2, utilizationPercentage: 90, isLowStock: true,
    pricingWindows: [{ windowId: 9, windowName: 'Early', startDateTime: '2026-01-01T00:00:00Z', endDateTime: '2026-02-01T00:00:00Z', quantityLimit: 10, quantitySold: 9, quantityAvailable: 1, isActive: true }] },
  { tierId: 1, tierName: 'General', basePrice: 10, totalAllocated: 100, totalSold: 40, totalAvailable: 60, utilizationPercentage: 40, pricingWindows: [] },
];

describe('step 189 inventory components', () => {
  beforeEach(() => vi.clearAllMocks());

  it('summary four metrics + utilization bar color bands', () => {
    const { rerender } = render(<InventorySummaryCard totalCapacity={120} totalSold={58} totalAvailable={62} utilizationPercentage={48} />);
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(screen.getByTestId('utilization-bar').className).toContain('bg-emerald-500');
    rerender(<InventorySummaryCard totalCapacity={120} totalSold={100} totalAvailable={20} utilizationPercentage={83} />);
    expect(screen.getByTestId('utilization-bar').className).toContain('bg-amber-500');
    rerender(<InventorySummaryCard totalCapacity={120} totalSold={115} totalAvailable={5} utilizationPercentage={96} />);
    expect(screen.getByTestId('utilization-bar').className).toContain('bg-red-500');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '96');
  });

  it('low stock alert severities', () => {
    const { rerender } = render(<LowStockAlert message="Only 2 tickets left in VIP tier" severity="critical" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Only 2 tickets left in VIP tier');
    expect(screen.getByRole('alert').className).toContain('bg-red-50');
    rerender(<LowStockAlert count={1} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/1 ticket tier is low/);
    rerender(<LowStockAlert count={0} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('table sorts, expands/collapses windows, shows price', () => {
    render(<InventoryTable tiers={tiers} onAdjust={vi.fn()} />);
    expect(screen.getByText('50.00')).toBeInTheDocument();
    expect(screen.getByText(/Early/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Collapse pricing windows for VIP/ }));
    expect(screen.queryByText(/Early/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Sold' }));
    const rows = screen.getAllByRole('row');
    // header, then General (40 sold) before VIP (18) ascending? 18 < 40 so VIP first asc
    expect(rows[1]).toHaveTextContent('VIP');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Sold' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('General');
  });

  it('table loading + error states', () => {
    const { rerender } = render(<InventoryTable tiers={[]} loading />);
    expect(screen.getAllByTestId('inventory-skeleton')).toHaveLength(3);
    rerender(<InventoryTable tiers={[]} error="Boom" onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
  });

  it('export button csv + json formats call service with format', async () => {
    mocks.get.mockResolvedValue({ data: new Blob(['a,b'], { type: 'text/csv' }), headers: { 'content-type': 'text/csv' } });
    const onComplete = vi.fn();
    render(<InventoryExportButton eventId="42" onExportComplete={onComplete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith(
      '/organizer/events/42/inventory/export',
      expect.objectContaining({ params: expect.objectContaining({ format: 'csv' }) })));
    fireEvent.change(screen.getByLabelText('Export format'), { target: { value: 'json' } });
    mocks.get.mockResolvedValue({ data: new Blob([JSON.stringify({ inventory: [] })], { type: 'application/json' }), headers: { 'content-type': 'application/json' } });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(true));
  });

  it('audit log fetches, renders delta, filters refetch', async () => {
    mocks.get.mockResolvedValue({ data: { total: 1, page: 1, limit: 20, adjustments: [
      { id: '1', tierId: '2', tierName: 'VIP', organizerName: 'Ada', adjustmentType: 'manual_increase',
        quantityBefore: 10, quantityAfter: 20, quantityDelta: 10, reason: 'demand', createdAt: '2026-01-05T10:00:00Z' },
    ] } });
    render(<InventoryAuditLog eventId="42" tiers={tiers} />);
    expect(await screen.findByText('+10')).toBeInTheDocument();
    expect(screen.getByText('10 → 20')).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith('/organizer/events/42/inventory/audit-log',
      expect.objectContaining({ params: expect.objectContaining({ page: 1 }) }));
    fireEvent.change(screen.getByLabelText('Filter by adjustment type'), { target: { value: 'manual_decrease' } });
    await waitFor(() => expect(mocks.get).toHaveBeenLastCalledWith('/organizer/events/42/inventory/audit-log',
      expect.objectContaining({ params: expect.objectContaining({ adjustmentType: 'manual_decrease' }) })));
  });

  it('adjust form validates negative/over-capacity, steppers, submits', () => {
    const onSubmit = vi.fn();
    render(<AdjustInventoryForm tiers={tiers} eventCapacity={120} onSubmit={onSubmit} onCancel={vi.fn()} />);
    const input = screen.getByLabelText(/new allocated quantity/i);
    fireEvent.change(input, { target: { value: '-5' } });
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    expect(screen.getByText(/Quantity cannot be negative/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '999' } });
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    expect(screen.getByText(/Quantity exceeds event capacity by 879 tickets/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    expect(input).toHaveValue(26);
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ tierIdOrWindowId: '2', newQuantity: 26 }));
  });
});
