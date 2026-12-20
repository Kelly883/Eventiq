import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
// @ts-expect-error jsx components without types
import CategoryCard from '../CategoryCard.jsx';
// @ts-expect-error jsx components without types
import TimelineVisualization from '../TimelineVisualization.jsx';
// @ts-expect-error jsx components without types
import PricingPreviewTimeline from '../PricingPreviewTimeline.jsx';
// @ts-expect-error jsx components without types
import PricingWindowCard from '../PricingWindowCard.jsx';
// @ts-expect-error jsx utils without types
import { effectiveTierPrice } from '../../utils';

const now = Date.now();
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const tier = { id: 1, name: 'Regular', price: 5000, currency: 'NGN' };
const liveWindow = {
  id: 11, ticket_category_id: 1, window_name: 'Flash Sale',
  start_date_time: iso(-86400000), end_date_time: iso(86400000),
  price: 3000, quantity_limit: 100, quantity_sold: 12, is_active: true,
  is_currently_active: true, priority: 1,
};
const upcomingWindow = {
  ...liveWindow, id: 12, window_name: 'Last Minute',
  start_date_time: iso(2 * 86400000), end_date_time: iso(3 * 86400000),
  price: 7000, is_currently_active: false,
};

describe('step168 pricing components', () => {
  it('CategoryCard collapses, shows base price/windows, Add Window fires', () => {
    const onAddWindow = vi.fn();
    render(<CategoryCard category={tier} windows={[liveWindow]} onAddWindow={onAddWindow} />);
    expect(screen.getByText(/Base price/)).toBeInTheDocument();
    expect(screen.getByText('Flash Sale')).toBeInTheDocument();
    expect(screen.getByText(/Available: 88/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add window for Regular/ }));
    expect(onAddWindow).toHaveBeenCalledWith(tier);
    fireEvent.click(screen.getByRole('button', { name: /Regular.*Base price/ }));
    expect(screen.queryByText('Flash Sale')).not.toBeInTheDocument();
  });

  it('TimelineVisualization positions focusable blocks and marks event date', () => {
    render(<TimelineVisualization windows={[liveWindow, upcomingWindow]} eventDate={iso(4 * 86400000)} />);
    expect(screen.getByRole('button', { name: /Flash Sale:.*Live now/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Last Minute:/ })).toBeInTheDocument();
    expect(screen.getByText(/Event:/)).toBeInTheDocument();
  });

  it('PricingPreviewTimeline shows current price, phases, countdown', () => {
    render(<PricingPreviewTimeline tier={tier} windows={[liveWindow, upcomingWindow]} />);
    expect(screen.getByText(/Current price:/)).toHaveTextContent(/3,000/);
    expect(screen.getByText('Live now')).toBeInTheDocument();
    expect(screen.getByText('Upcoming')).toBeInTheDocument();
    expect(screen.getByText(/Next price change in/)).toBeInTheDocument();
  });

  it('PricingWindowCard loading skeleton and edit/delete callbacks', () => {
    const { rerender } = render(<PricingWindowCard window={liveWindow} loading />);
    expect(screen.getByLabelText('Loading pricing window')).toBeInTheDocument();
    const onEdit = vi.fn(); const onDelete = vi.fn();
    rerender(<PricingWindowCard window={liveWindow} tiers={[tier]} onEdit={onEdit} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onEdit).toHaveBeenCalledWith(liveWindow);
    expect(onDelete).toHaveBeenCalledWith(liveWindow);
  });

  it('effectiveTierPrice: early bird without end date is NOT active (backend contract)', () => {
    const noEnd = { ...tier, early_bird_price: 4000, early_bird_end_date: null };
    expect(effectiveTierPrice(noEnd, []).source).toBe('base');
    const withEnd = { ...tier, early_bird_price: 4000, early_bird_end_date: iso(86400000) };
    expect(effectiveTierPrice(withEnd, [])).toMatchObject({ price: 4000, source: 'early_bird' });
    expect(effectiveTierPrice(withEnd, [liveWindow])).toMatchObject({ price: 3000, source: 'window' });
  });
});
