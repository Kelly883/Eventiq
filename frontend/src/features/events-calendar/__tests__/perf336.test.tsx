import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';

const fetchDayEvents = vi.hoisted(() => vi.fn());
vi.mock('../services/eventsCalendarService', () => ({
  eventsCalendarService: {
    fetchCalendarEvents: vi.fn(),
    fetchDayEvents: (...a: unknown[]) => fetchDayEvents(...a),
  },
}));

import CalendarGrid from '../components/calendar/CalendarGrid';
import { toCalendarGridEvents } from '../utils/calendarEvents';
import type { CalendarApiEvent } from '../types';
// @ts-ignore JS hooks
import { useRealTimeInventory, useDayInventoryPolling } from '../hooks/useRealTimeInventory';

/**
 * PRD 336 performance / polling-leak tests.
 *
 * Honest limits: jsdom has no layout/paint, so the <2s assertion
 * covers React render + react-big-calendar DOM construction for
 * 150 events, NOT browser paint, network, or a real device. There is
 * no virtualization in the month grid (react-big-calendar caps each
 * day cell with a "+N more" overflow), so this measures the real
 * component as shipped. Coverage: @vitest/coverage-v8 is not
 * installed in this repo, so >80% coverage is UNMEASURED — not
 * claimed here or in the step report.
 */
const apiEvent = (i: number): CalendarApiEvent => {
  const day = (i % 28) + 1;
  const dd = String(day).padStart(2, '0');
  return {
    id: i + 1,
    organizer_id: 7,
    title: `Event ${i + 1}`,
    start_datetime: `2026-12-${dd}T19:00:00`,
    end_datetime: `2026-12-${dd}T23:00:00`,
    venue_name: 'Eko Convention Centre',
    venue_address: 'Lagos',
    status: 'published',
    category: 'Music',
    capacity: 200,
    total_available: 100,
    total_sold: 100,
    min_price: 50,
    max_price: 150,
    popularity: 40,
    availability_status: i % 3 === 0 ? 'sold_out' : 'available',
    organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  } as CalendarApiEvent;
};

describe('PRD 336 calendar performance (jsdom render)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('renders 150 events in under 2s (jsdom DOM construction)', () => {
    const events = toCalendarGridEvents(Array.from({ length: 150 }, (_, i) => apiEvent(i)));
    expect(events).toHaveLength(150);
    const start = performance.now();
    render(<CalendarGrid events={events} date={new Date(2026, 11, 15)} />);
    const elapsed = performance.now() - start;
    expect(screen.getByRole('region', { name: 'Event calendar' })).toBeInTheDocument();
    // Day-count badges prove all 150 were grouped into the grid.
    const badges = screen.getAllByLabelText(/\d+ events?/);
    const total = badges.reduce(
      (sum, b) => sum + Number(/(\d+)/.exec(b.getAttribute('aria-label') ?? '')?.[1] ?? 0),
      0,
    );
    expect(total).toBe(150);
    console.info(`[336] 150-event calendar jsdom render: ${elapsed.toFixed(1)}ms`);
    expect(elapsed).toBeLessThan(2000);
  });

  it('maps 500 API events to grid events quickly and drops none valid', () => {
    const rows = Array.from({ length: 500 }, (_, i) => apiEvent(i));
    const start = performance.now();
    const mapped = toCalendarGridEvents(rows);
    expect(mapped).toHaveLength(500);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('inventory polling leaves no timers and makes no calls after unmount', async () => {
    vi.useFakeTimers();
    fetchDayEvents.mockResolvedValue([
      { id: 7, total_available: 40, total_sold: 10, availability_status: 'available' },
    ]);
    const timersBefore = vi.getTimerCount();
    const inv = renderHook(() => useRealTimeInventory(7, '2026-12-20', 30_000));
    const onUpdate = vi.fn();
    const day = renderHook(() =>
      useDayInventoryPolling('2026-12-20', { enabled: true, intervalMs: 30_000, onUpdate }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(vi.getTimerCount()).toBeGreaterThan(timersBefore);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    const callsAtUnmount = fetchDayEvents.mock.calls.length;
    expect(callsAtUnmount).toBeGreaterThan(1);

    inv.unmount();
    day.unmount();
    expect(vi.getTimerCount()).toBe(timersBefore);
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(fetchDayEvents.mock.calls.length).toBe(callsAtUnmount);
  });

  it('repeated mount/unmount cycles do not accumulate timers', async () => {
    vi.useFakeTimers();
    fetchDayEvents.mockResolvedValue([]);
    const timersBefore = vi.getTimerCount();
    for (let i = 0; i < 5; i += 1) {
      const hook = renderHook(() => useRealTimeInventory(7, '2026-12-20', 30_000));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      hook.unmount();
    }
    expect(vi.getTimerCount()).toBe(timersBefore);
  });
});
