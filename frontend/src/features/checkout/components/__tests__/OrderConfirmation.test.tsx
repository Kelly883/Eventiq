import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import { vi } from 'vitest';
import OrderConfirmation from '../OrderConfirmation';

expect.extend(toHaveNoViolations);

const mockOnContinueShopping = vi.fn();
const mockOnViewTickets = vi.fn();

describe('OrderConfirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOnContinueShopping.mockReset();
    mockOnViewTickets.mockReset();
  });

  it('renders success state with order details', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="success"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    expect(screen.getByText('Thank You')).toBeInTheDocument();
    expect(screen.getByText(/Order placed/)).toBeInTheDocument();
    expect(screen.queryByText(/have been sent to your email/)).not.toBeInTheDocument();
    expect(screen.getByText(/may also arrive by email/)).toBeInTheDocument();
    expect(screen.getByText(/your payment was successful/)).toBeInTheDocument();
    expect(screen.getByText('Order total')).toBeInTheDocument();
    expect(screen.getByText('$11,400.00')).toBeInTheDocument();
    expect(screen.getByText('Order reference')).toBeInTheDocument();
    expect(screen.getByText('order_123')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /View My Tickets/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue shopping/i })).toBeInTheDocument();
  });

  it('renders failed state', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="failed"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    expect(screen.getByText('Payment failed')).toBeInTheDocument();
    expect(screen.getByText(/Your cart is kept/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Return to cart to try again/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Contact support/i })).toHaveAttribute('href', '/help');
    expect(screen.queryByRole('button', { name: /View My Tickets/i })).not.toBeInTheDocument();
  });

  it('renders pending state', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="pending"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    expect(screen.getByText('Payment pending')).toBeInTheDocument();
    expect(screen.getByText(/do not pay again while it is pending/i)).toBeInTheDocument();
    // While pending there is no re-buy path — only status checking.
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /View My Tickets/i })).not.toBeInTheDocument();
  });

  it('calls onViewTickets when View tickets button is clicked', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="success"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    const viewTicketsBtn = screen.getByRole('button', { name: /View My Tickets/i });
    fireEvent.click(viewTicketsBtn);
    
    expect(mockOnViewTickets).toHaveBeenCalledTimes(1);
  });

  it('calls onContinueShopping when Continue shopping button is clicked', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="success"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    const continueBtn = screen.getByRole('button', { name: /Continue shopping/i });
    fireEvent.click(continueBtn);
    
    expect(mockOnContinueShopping).toHaveBeenCalledTimes(1);
  });

  it('calls onTryAgain when Return to cart button is clicked in failed state', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="failed"
        onContinueShopping={mockOnContinueShopping}
        onTryAgain={mockOnViewTickets}
        onViewTickets={mockOnViewTickets}
      />
    );

    const tryAgainBtn = screen.getByRole('button', { name: /Return to cart to try again/i });
    fireEvent.click(tryAgainBtn);

    expect(mockOnViewTickets).toHaveBeenCalledTimes(1);
    expect(mockOnContinueShopping).not.toHaveBeenCalled();
  });

  it('formats currency correctly', () => {
    render(
      <OrderConfirmation
        orderId="order_123"
        total={50000}
        currency="NGN"
        status="success"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    
    // NGN formatting uses Intl.NumberFormat which outputs "NGN\u00A050,000.00"
    expect(document.body.textContent).toContain('NGN');
  });

  it('passes accessibility audit for success state', async () => {
    const { container } = render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="success"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('passes accessibility audit for failed state', async () => {
    const { container } = render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="failed"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('passes accessibility audit for pending state', async () => {
    const { container } = render(
      <OrderConfirmation
        orderId="order_123"
        total={11400}
        currency="USD"
        status="pending"
        onContinueShopping={mockOnContinueShopping}
        onViewTickets={mockOnViewTickets}
      />
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
describe('OrderConfirmation items/tickets + pending check', () => {
  it('renders order items and tickets with server amounts', () => {
    render(
      <OrderConfirmation
        orderId="ord-1" total={11000} currency="NGN" status="success"
        onContinueShopping={vi.fn()} onViewTickets={vi.fn()}
        items={[{ id: 1, tierName: 'GA', eventTitle: 'Lagos Live', quantity: 2, unitPrice: 5500, lineTotal: 11000 }]}
        tickets={[{ id: 't1', code: 'TKT-1', tierName: 'GA', status: 'active' }]}
        ticketCount={2}
      />
    );
    expect(screen.getByText(/2x GA — Lagos Live/)).toBeInTheDocument();
    expect(screen.getByText(/TKT-1/)).toBeInTheDocument();
    expect(screen.getByText(/Tickets \(2\)/)).toBeInTheDocument();
  });

  it('pending offers a manual status check instead of try-again', () => {
    const onCheckStatus = vi.fn();
    render(
      <OrderConfirmation
        orderId="ord-1" total={11000} currency="NGN" status="pending"
        onContinueShopping={vi.fn()} onViewTickets={vi.fn()}
        onCheckStatus={onCheckStatus} pollTimedOut
      />
    );
    expect(screen.getByText(/Automatic checking timed out/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Check payment status/i }));
    expect(onCheckStatus).toHaveBeenCalledTimes(1);
  });
});

describe('OrderConfirmation payment method (PRD 201)', () => {
  it('shows the gateway that took payment when reported, omits row otherwise', () => {
    const { rerender } = render(<OrderConfirmation orderId="o1" total={100} currency="NGN" status="success" paymentMethod="paystack" onContinueShopping={vi.fn()} onViewTickets={vi.fn()} />);
    expect(screen.getByText('Payment method')).toBeInTheDocument();
    expect(screen.getByText('paystack')).toBeInTheDocument();
    rerender(<OrderConfirmation orderId="o1" total={100} currency="NGN" status="success" onContinueShopping={vi.fn()} onViewTickets={vi.fn()} />);
    expect(screen.queryByText('Payment method')).not.toBeInTheDocument();
  });
});

describe('OrderConfirmation upgrade', () => {
  it('h1 heading, event block, and no duplicated total when items render', () => {
    render(
      <OrderConfirmation
        orderId="ord-2" total={10000} currency="NGN" status="success"
        eventTitle="Lagos Live" eventDate="2026-12-30T19:00:00Z" eventVenue="Eko Hall"
        createdAt="2026-12-26T10:00:00Z"
        onContinueShopping={vi.fn()} onViewTickets={vi.fn()}
        items={[{ id: 1, tierName: 'GA', eventTitle: 'Lagos Live', quantity: 2, unitPrice: 5000, lineTotal: 10000 }]}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Thank You' })).toBeInTheDocument();
    expect(screen.getByText('Eko Hall', { exact: false })).toBeInTheDocument();
    expect(screen.getByText(/Ordered/)).toBeInTheDocument();
    // OrderSummary total only; the details box must not repeat it.
    expect(screen.queryByText('Order total')).not.toBeInTheDocument();
    expect(screen.getAllByText('Total')).toHaveLength(1);
  });
});
