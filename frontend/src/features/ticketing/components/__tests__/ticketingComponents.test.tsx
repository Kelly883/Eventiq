import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
// @ts-expect-error jsx components without types
import EarlyBirdBadge from '../EarlyBirdBadge.jsx';
// @ts-expect-error jsx components without types
import BenefitsDisplay from '../BenefitsDisplay.jsx';
// @ts-expect-error jsx components without types
import PricingComparison from '../PricingComparison.jsx';
// @ts-expect-error jsx components without types
import TicketTierForm from '../../../events/components/TicketTierForm.jsx';
import TicketTierCard from '../../../events/components/TicketTierCard';

const future = new Date(Date.now() + 86400000).toISOString();
const past = new Date(Date.now() - 86400000).toISOString();
const tier = {
  id: 1, name: 'VIP', price: 100, currency: 'NGN', quantity: 100, sold_count: 55,
  available_count: 45, early_bird_price: 80, early_bird_end_date: future,
  benefits_description: 'x'.repeat(200), max_per_customer: 5,
  sales_end_date: future, tier_image_url: 'https://example.com/tier.jpg',
};

describe('step167 ticketing components', () => {
  it('EarlyBirdBadge only when active, with discount %', () => {
    const { rerender } = render(<EarlyBirdBadge tier={tier} />);
    expect(screen.getByText(/Early Bird:.*20% off/)).toBeInTheDocument();
    rerender(<EarlyBirdBadge tier={{ ...tier, early_bird_end_date: past }} />);
    expect(screen.queryByText(/Early Bird/)).not.toBeInTheDocument();
    rerender(<EarlyBirdBadge regularPrice={50} earlyBirdPrice={50} currencySymbol="$" />);
    expect(screen.queryByText(/Early Bird/)).not.toBeInTheDocument();
    rerender(<EarlyBirdBadge regularPrice={50} earlyBirdPrice={35} currencySymbol="$" />);
    expect(screen.getByText(/Early Bird: \$35\.00 \(30% off\)/)).toBeInTheDocument();
  });

  it('BenefitsDisplay truncates, expands, renders nothing when empty', () => {
    const { rerender } = render(<BenefitsDisplay benefits={'y'.repeat(300)} maxLength={120} />);
    expect(screen.getByRole('button', { name: 'Read more' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Read more' }));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
    rerender(<BenefitsDisplay benefits="" />);
    expect(screen.queryByText(/Benefits/)).not.toBeInTheDocument();
  });

  it('PricingComparison sorts by effective price and marks best value', () => {
    const onSelect = vi.fn();
    render(
      <PricingComparison
        onSelect={onSelect}
        tiers={[
          { id: 2, name: 'VIP', price: 200, currency: 'NGN' },
          { id: 1, name: 'Regular', price: 100, currency: 'NGN', early_bird_price: 80, early_bird_end_date: future },
          { id: 3, name: 'Premium', price: 150, currency: 'NGN' },
        ]}
      />,
    );
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(['Regular', 'Premium', 'VIP']);
    expect(screen.getByText('Best value')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Select VIP/ }));
    expect(onSelect).toHaveBeenCalled();
  });

  it('TicketTierCard shows early bird, remaining, limit, sales end; select works', async () => {
    const onSelect = vi.fn().mockResolvedValue(undefined);
    render(<TicketTierCard tier={tier as never} onSelect={onSelect} />);
    expect(screen.getByText(/Early Bird:/)).toBeInTheDocument();
    expect(screen.getByText(/45 tickets remaining of 100/)).toBeInTheDocument();
    expect(screen.getByText(/Max 5 per customer/)).toBeInTheDocument();
    expect(screen.getByText(/On sale until/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add VIP ticket/ }));
    expect(await screen.findByText('Added to cart ✓')).toBeInTheDocument();
    expect(screen.queryByText('Added to cart!')).not.toBeInTheDocument();
  });

  it('TicketTierCard rejected select shows error, not stuck added state', async () => {
    render(<TicketTierCard tier={tier as never} onSelect={vi.fn().mockRejectedValue(new Error('no'))} />);
    fireEvent.click(screen.getByRole('button', { name: /Add VIP ticket/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not add/);
    expect(screen.queryByText('Added to cart ✓')).not.toBeInTheDocument();
  });

  it('single TicketTierForm validates then saves numeric payload', () => {
    const onSave = vi.fn();
    render(<TicketTierForm tier={null} onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save Tier' }));
    expect(screen.getByText('Tier name is required')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Tier name/), { target: { value: 'Regular' } });
    fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/^Quantity/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/Early bird price/), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Tier' }));
    expect(screen.getByText(/less than the regular price/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Early bird price/), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Tier' }));
    expect(screen.getByText(/end date is required/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Early bird end/), { target: { value: '2099-01-01T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Tier' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Regular', price: 100, quantity: 10, early_bird_price: 80 }));
  });
});
