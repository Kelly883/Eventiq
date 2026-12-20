import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), showToast: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, patch: mocks.patch },
  showToast: mocks.showToast,
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JSX component
import AdjustInventoryModal from '../pages/AdjustInventoryModal';
// @ts-ignore JSX component
import AdjustInventoryForm from '../components/AdjustInventoryForm';

const tiers = [{
  tierId: '7', tierName: 'General', totalAllocated: 100, totalSold: 40, totalAvailable: 60,
  pricingWindows: [],
}];

function submitQuantity(value: string) {
  fireEvent.change(screen.getByLabelText(/new allocated quantity/i), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: /save adjustment/i }));
}

describe('PRD 300 inventory error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('409 shows allocation message and stays open', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 409, data: { message: 'conflict' } } });
    const onClose = vi.fn();
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={onClose} onAdjusted={vi.fn()} />);
    submitQuantity('120');
    expect(await screen.findByText(/This adjustment would exceed the tier's allocation/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^retry$/i })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('429 shows wait message and stays open', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 429, data: {} } });
    const onClose = vi.fn();
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={onClose} onAdjusted={vi.fn()} />);
    submitQuantity('120');
    expect(await screen.findByText(/Too many adjustments\. Please wait a moment and try again/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('404 shows Tier not found and closes', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 404, data: { message: 'not found' } } });
    const onClose = vi.fn();
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={onClose} onAdjusted={vi.fn()} />);
    submitQuantity('120');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.showToast).toHaveBeenCalledWith('Tier not found', expect.any(String), 'error');
  });

  it('500 shows friendly message with Retry, no server text', async () => {
    mocks.patch.mockRejectedValue({ response: { status: 500, data: { message: 'SQLSTATE boom' } }, message: 'Request failed with status code 500' });
    render(<AdjustInventoryModal eventId="42" tiers={tiers} onClose={vi.fn()} onAdjusted={vi.fn()} />);
    submitQuantity('120');
    expect(await screen.findByText(/Something went wrong\. Please try again\./)).toBeTruthy();
    expect(screen.queryByText(/SQLSTATE/)).toBeNull();
  });

  it('form: negative and over-capacity highlight with exact messages', () => {
    render(<AdjustInventoryForm tiers={tiers} eventCapacity={120} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    const input = screen.getByLabelText(/new allocated quantity/i);
    submitQuantity('-5');
    expect(screen.getByText(/Quantity cannot be negative/)).toBeTruthy();
    expect(input.className).toContain('border-red-500');
    submitQuantity('170');
    expect(screen.getByText(/Quantity exceeds event capacity by 50 tickets/)).toBeTruthy();
  });
});
