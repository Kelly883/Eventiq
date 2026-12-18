import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ result: {} as Record<string, unknown> }));
vi.mock('../../hooks/useDashboardMetrics', () => ({
  useDashboardMetrics: () => mocks.result,
}));

import { MetricCardRow } from '../MetricCard';

describe('MetricCardRow', () => {
  it('shows revenue per currency, never one mixed total, and untracked page views', () => {
    mocks.result = {
      isLoading: false,
      error: null,
      data: {
        totalEvents: 4,
        eventsPublished: 3,
        totalTicketsSold: 120,
        revenueByCurrency: [
          { currency: 'NGN', net: 1500 },
          { currency: 'USD', net: 200 },
        ],
        totalPageViews: null,
        pageViewsAvailable: false,
        revenueTrend: { direction: 'up', percentage: '+5%' },
        eventsTrend: { direction: 'neutral', percentage: '0%' },
        ticketsTrend: { direction: 'up', percentage: '+10%' },
        pageViewsTrend: { direction: 'neutral', percentage: '0%' },
      },
    };
    render(<MetricCardRow />);
    expect(screen.getByText(/1,500/)).toBeInTheDocument();
    expect(screen.getByText(/200/)).toBeInTheDocument();
    expect(screen.queryByText(/1,700/)).not.toBeInTheDocument();
    expect(screen.getByText(/not tracked/i)).toBeInTheDocument();
    // Real tickets trend shows; multi-currency revenue trend stays hidden.
    expect(screen.getByText(/\+10%/)).toBeInTheDocument();
    expect(screen.queryByText(/\+5%/)).not.toBeInTheDocument();
  });

  it('hides trend badges entirely when trends are null (all_time)', () => {
    mocks.result = {
      isLoading: false,
      error: null,
      data: {
        totalEvents: 2,
        eventsPublished: 2,
        totalTicketsSold: 10,
        ticketsRefunded: 0,
        revenueByCurrency: [{ currency: 'NGN', net: 1500 }],
        totalPageViews: null,
        pageViewsAvailable: false,
        revenueTrend: null,
        eventsTrend: null,
        ticketsTrend: null,
        pageViewsTrend: null,
      },
    };
    render(<MetricCardRow />);
    expect(screen.getByText(/1,500/)).toBeInTheDocument();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/trending/i)).not.toBeInTheDocument();
  });

  it('shows no fake revenue zero when there are no sales', () => {
    mocks.result = {
      isLoading: false,
      error: null,
      data: {
        totalEvents: 0,
        eventsPublished: 0,
        totalTicketsSold: 0,
        revenueByCurrency: [],
        totalPageViews: null,
        pageViewsAvailable: false,
        revenueTrend: null,
        eventsTrend: null,
        ticketsTrend: null,
        pageViewsTrend: null,
      },
    };
    render(<MetricCardRow />);
    expect(screen.getByText(/no sales yet/i)).toBeInTheDocument();
  });
});
