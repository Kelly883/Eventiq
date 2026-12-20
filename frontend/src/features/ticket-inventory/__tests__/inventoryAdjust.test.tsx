import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, patch: mocks.patch },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS service module
import { inventoryService } from '../services/inventoryService';
// @ts-ignore JSX component
import AdjustInventoryModal from '../pages/AdjustInventoryModal';

const tiers = [{
  tierId: '7', tierName: 'General', totalAllocated: 100, totalSold: 40, totalAvailable: 60,
  pricingWindows: [{ windowId: 'w1', windowName: 'Early bird', quantityLimit: 50, quantitySold: 10, quantityAvailable: 40 }],
}];

describe('inventoryService.adjustInventory contract', () => {
  beforeEach(() => vi.clearAllMocks());
  it('PATCHes the real adjust endpoint with tierIdOrWindowId/newQuantity/reason', async () => {
    mocks.patch.mockResolvedValue({ data: { tierId: '7', newQuantity: 120, previousQuantity: 100, quantityDelta: 20 } });
    const res = await inventoryService.adjustInventory('42', { tierIdOrWindowId: 7, newQuantity: 120, reason: 'more demand' });
    expect(mocks.patch).toHaveBeenCalledWith('/organizer/events/42/inventory/adjust', {
      tierIdOrWindowId: '7', newQuantity: 120, reason: 'more demand',
    });
    expect(res.newQuantity).toBe(120);
  });
  it('does not swallow server errors', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 400, data: { message: 'Validation failed', errors: { newQuantity: ['below sold'] } } } });
    await expect(inventoryService.adjustInventory('42', { tierIdOrWindowId: '7', newQuantity: 1 })).rejects.toBeTruthy();
  });
});

describe('AdjustInventoryModal', () => {
  beforeEach(() => vi.clearAllMocks());
  it('validates quantity below sold without calling the API', async () => {
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={vi.fn()} onAdjusted={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/new allocated quantity/i), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    expect(await screen.findByText(/cannot be less than already sold \(40\)/i)).toBeTruthy();
    expect(mocks.patch).not.toHaveBeenCalled();
  });
  it('saves via the API, reports the result, and closes', async () => {
    mocks.patch.mockResolvedValue({ data: { tierId: '7', tierName: 'General', previousQuantity: 100, newQuantity: 120, quantityDelta: 20 } });
    const onAdjusted = vi.fn(); const onClose = vi.fn();
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={onClose} onAdjusted={onAdjusted} />);
    fireEvent.change(screen.getByLabelText(/new allocated quantity/i), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    await waitFor(() => expect(onAdjusted).toHaveBeenCalledWith(expect.objectContaining({ newQuantity: 120 })));
    expect(onClose).toHaveBeenCalled();
  });
  it('surfaces server field errors and stays open', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 400, data: { message: 'Validation failed', errors: { newQuantity: ['Total inventory after adjustment would exceed event capacity'] } } } });
    const onClose = vi.fn();
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={onClose} onAdjusted={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/new allocated quantity/i), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
    expect(await screen.findByText(/exceed event capacity/i)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
