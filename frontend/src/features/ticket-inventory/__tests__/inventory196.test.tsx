import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
// @ts-ignore JSX components
import AdjustInventoryForm from '../components/AdjustInventoryForm';
// @ts-ignore
import InventoryTable from '../components/InventoryTable';

const tiers = [
  {
    tierId: '1', tierName: 'Regular', basePrice: 1000, totalAllocated: 50,
    totalSold: 45, totalAvailable: 5, utilizationPercentage: 90,
    isLowStock: true, pricingWindows: [],
  },
  {
    tierId: '2', tierName: 'VIP', basePrice: 5000, totalAllocated: 50,
    totalSold: 10, totalAvailable: 40, utilizationPercentage: 20,
    isLowStock: false, pricingWindows: [],
  },
];

describe('step196 inventory', () => {
  it('apply is disabled until quantity changes; capacity is event capacity', () => {
    const onSubmit = vi.fn();
    render(<AdjustInventoryForm tiers={tiers} eventCapacity={1000}
      onSubmit={onSubmit} onCancel={() => {}} />);
    const apply = screen.getByRole('button', { name: /save adjustment/i });
    expect(apply).toBeDisabled();
    // 150 exceeds allocated total (100) but not event capacity (1000):
    // must be allowed client-side (server checks total vs capacity).
    fireEvent.change(screen.getByLabelText(/new allocated quantity/i),
      { target: { value: '150' } });
    expect(apply).not.toBeDisabled();
    fireEvent.click(apply);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ newQuantity: 150 }));
  });

  it('table filters by tier search and low-stock, shows utilization bar', () => {
    render(<InventoryTable tiers={tiers} onAdjust={() => {}} />);
    expect(screen.getByText('Regular')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /regular utilization/i }))
      .toHaveAttribute('aria-valuenow', '90');
    fireEvent.change(screen.getByLabelText(/filter tiers/i), { target: { value: 'vip' } });
    expect(screen.queryByText('Regular')).not.toBeInTheDocument();
    expect(screen.getByText('VIP')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/filter tiers/i), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText(/low stock only/i));
    expect(screen.getByText('Regular')).toBeInTheDocument();
    expect(screen.queryByText('VIP')).not.toBeInTheDocument();
  });
});
