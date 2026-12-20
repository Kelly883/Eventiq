import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, logout: vi.fn() }),
}));

// @ts-ignore JS page module (normalizeOverview is a named export)
import { normalizeOverview } from '../pages/UserDashboardPage';

/**
 * Step 339 dashboard/tickets testing gaps. Already covered elsewhere:
 * dashboard page states + preferences + auto-refresh
 * (UserDashboardPage.test), organizer preferences/filters (testing335,
 * dashboardData), utils/trends (dashboardUtils.test), my-tickets
 * grouping/filter/search/pagination/held state (myTickets.test),
 * delivery badge colours (deliveryComponents175,
 * dashboardTicketComponents176), backend overview/preferences/
 * my-tickets upcoming-vs-past + rate limits (DashboardEndpointTest,
 * MyTicketsDashboardTest).
 */
describe('step 339 dashboard/tickets testing gaps', () => {
  it('empty/missing overview yields honest zeros, never fabricated activity', () => {
    for (const raw of [null, undefined, {}, { data: null }, { data: {} }]) {
      const o = normalizeOverview(raw);
      expect(o.totalTickets).toBe(0);
      expect(o.upcomingTickets).toBe(0);
      expect(o.pastTickets).toBe(0);
      expect(o.checkedIn).toBe(0);
      expect(o.upcomingEvents).toEqual([]);
      expect(o.recentTickets).toEqual([]);
      expect(o.recommendations).toEqual([]);
      expect(o.currency).toBe('NGN');
    }
  });

  it('snake_case backend shape maps counts, upcoming events and recent tickets', () => {
    const o = normalizeOverview({
      data: {
        total_tickets: 6,
        upcoming_tickets: 2,
        past_tickets: 4,
        checked_in: 3,
        total_spent: 45000,
        currency: 'NGN',
        upcoming_events: [
          { id: 11, title: 'Lagos Live', start_datetime: '2027-01-15T19:00:00Z', venue_name: 'Eko Hall', ticket_count: 2 },
        ],
        recent_activity: [
          {
            id: 5, event_name: 'Lagos Live', ticket_id: 'TCK-5', status: 'confirmed',
            tier_name: 'VIP', purchased_at: '2026-12-01T00:00:00Z', delivery_status: 'sent',
          },
        ],
      },
    });
    expect(o.totalTickets).toBe(6);
    expect(o.upcomingTickets).toBe(2);
    expect(o.checkedIn).toBe(3);
    expect(o.totalSpent).toBe(45000);
    expect(o.upcomingEvents).toEqual([
      expect.objectContaining({ id: 11, title: 'Lagos Live', location: 'Eko Hall', ticketCount: 2 }),
    ]);
    expect(o.recentTickets).toEqual([
      expect.objectContaining({
        id: 5, eventTitle: 'Lagos Live', reference: 'TCK-5',
        tierName: 'VIP', deliveryStatus: 'sent',
      }),
    ]);
  });

  it('upcoming count derives from listed events when the count field is absent', () => {
    const o = normalizeOverview({
      data: {
        upcoming_events: [
          { event: { id: 1, title: 'A' }, ticket_count: 1 },
          { event: { id: 2, title: 'B' }, ticket_count: 3 },
        ],
      },
    });
    expect(o.upcomingEvents.map((e) => e.title)).toEqual(['A', 'B']);
    expect(o.upcomingTickets).toBe(2);
    expect(o.upcomingEventsCount).toBe(2);
  });

  it('non-array list fields degrade to empty instead of crashing the dashboard', () => {
    const o = normalizeOverview({
      data: {
        upcoming_events: 'nope',
        recentActivity: { id: 1 },
        recommendations: 42,
        totalTickets: 1,
      },
    });
    expect(o.upcomingEvents).toEqual([]);
    expect(o.recentTickets).toEqual([]);
    expect(o.recommendations).toEqual([]);
    expect(o.totalTickets).toBe(1);
  });
});
