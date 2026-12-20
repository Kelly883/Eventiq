import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PaymentForm from '../PaymentForm';
import OrderSummary from '../OrderSummary';
import CartItemRow from '../CartItemRow';

describe('step 173 checkout components', () => {
  it('PaymentForm gateway radio actually switches and parent onSubmit receives it', async () => {
    const onSubmit = vi.fn();
    render(<PaymentForm amount={10000} currency="NGN" email="a@b.com" isLoading={false}
      onSuccess={vi.fn()} onError={vi.fn()} onSubmit={onSubmit} submitLabel="Pay now" />);
    fireEvent.click(screen.getByRole('radio', { name: /flutterwave/i }));
    expect(screen.getByRole('radio', { name: /flutterwave/i })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /pay now/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ email: 'a@b.com', gateway: 'flutterwave' }));
  });
  it('PaymentForm rejects invalid email in parent mode', async () => {
    const onSubmit = vi.fn();
    render(<PaymentForm amount={100} currency="NGN" email="nope" isLoading={false}
      onSuccess={vi.fn()} onError={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: /pay with paystack/i }));
    expect(await screen.findByText(/valid email/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('OrderSummary hides zero fees, retry fires', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<OrderSummary items={[{ id: '1', ticketTierId: '3', quantity: 2, unitPrice: 5000, tierName: 'GA', eventTitle: 'Gig' }]}
      subtotal={10000} fees={0} total={10000} currency="NGN" />);
    expect(screen.queryByText(/service fee/i)).not.toBeInTheDocument();
    expect(screen.getByText(/GA — Gig/)).toBeInTheDocument();
    rerender(<OrderSummary items={[]} subtotal={0} fees={0} total={0} currency="NGN" error="Boom" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it('CartItemRow unique quantity ids, max cap, unit price', () => {
    const item = { ticketTierId: '3', quantity: 2, unitPrice: 5000, eventTitle: 'Gig', eventDate: '2027-01-01', eventVenue: 'Hall', tierName: 'GA', currency: 'NGN' };
    render(<><CartItemRow item={item} quantity={2} maxQuantity={2} onQuantityChange={vi.fn()} onRemove={vi.fn()} />
      <CartItemRow item={item} quantity={1} onQuantityChange={vi.fn()} onRemove={vi.fn()} /></>);
    const ids = screen.getAllByRole('status').map((el) => el.id);
    expect(new Set(ids).size).toBe(2);
    expect(screen.getAllByRole('button', { name: /increase ga/i })[0]).toBeDisabled();
    expect(screen.getAllByText(/each/).length).toBeGreaterThan(0);
  });
});
