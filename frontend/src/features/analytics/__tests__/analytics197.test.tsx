import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn() },
}));
import { api } from '../../../lib/api';
import { analyticsService } from '../services/analyticsService';
import { CurrencyTotalsCards, TiersSection } from '../components/AnalyticsShared';

describe('step197 analytics trends/live/tier filter', () => {
  it('service retains trends_by_currency and lastUpdatedAt', async () => {
    (api.get as any).mockResolvedValue({
      data: {
        data: {
          event: { id: 7, title: 'Gala' },
          totals_by_currency: [{
            currency: 'NGN', gross: 100, refunds: 0, net: 100,
            orders: 2, tickets_sold: 2, tickets_refunded: 0, net_tickets: 2,
          }],
          timeline: [], tiers: [],
          trends_by_currency: [{
            currency: 'NGN', revenueTrend: 'up', ticketsTrend: 'down',
            previousNet: 50, previousNetTickets: 4,
          }],
          lastUpdatedAt: '2026-12-20T12:00:00Z',
        },
      },
    });
    const summary: any = await analyticsService.getSummary(7, {
      startDate: '2026-12-01', endDate: '2026-12-20',
      timezone: 'Africa/Lagos', interval: 'day',
    } as any);
    expect(summary.trends_by_currency).toEqual([expect.objectContaining({
      currency: 'NGN', revenueTrend: 'up', previousNet: 50,
    })]);
    expect(summary.lastUpdatedAt).toBe('2026-12-20T12:00:00Z');
  });

  it('totals card shows trend vs previous period', () => {
    render(<CurrencyTotalsCards
      totals={[{
        currency: 'NGN', gross: 100, refunds: 0, net: 100, orders: 2,
        tickets_sold: 2, tickets_refunded: 0, net_tickets: 2,
      }]}
      trends={[{
        currency: 'NGN', revenueTrend: 'up', ticketsTrend: 'down',
        previousNet: 50, previousNetTickets: 4,
      }]}
    />);
    expect(screen.getByText(/revenue up vs previous period/i)).toBeInTheDocument();
    expect(screen.getByText(/tickets down vs previous period/i)).toBeInTheDocument();
  });

  it('tier section filters by tier name', () => {
    const tier = (id: number, name: string) => ({
      tier_id: id, name, currency: 'NGN', gross: 10, refunds: 0, net: 10,
      tickets_sold: 1, tickets_refunded: 0, net_tickets: 1,
    });
    render(<TiersSection tiers={[tier(1, 'Regular'), tier(2, 'VIP')]} />);
    fireEvent.change(screen.getByLabelText(/filter tiers/i), { target: { value: 'vip' } });
    expect(screen.queryByText('Regular')).not.toBeInTheDocument();
    expect(screen.getByText('VIP')).toBeInTheDocument();
  });
});
