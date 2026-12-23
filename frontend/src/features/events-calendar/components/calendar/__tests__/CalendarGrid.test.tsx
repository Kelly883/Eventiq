import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

// Capture the props CalendarGrid hands react-big-calendar.
const captured: { props: Record<string, any> | null } = { props: null };
vi.mock('react-big-calendar', () => ({
  Calendar: (props: Record<string, any>) => {
    captured.props = props;
    return <div data-testid="rbc" />;
  },
  dateFnsLocalizer: () => ({}),
}));
vi.mock('react-big-calendar/lib/css/react-big-calendar.css', () => ({}));

import CalendarGrid from '../CalendarGrid';
import { toCalendarGridEvents } from '../../../utils/calendarEvents';
import type { CalendarApiEvent } from '../../../types';

const apiEvent = (overrides: Partial<CalendarApiEvent> = {}): CalendarApiEvent => ({
  id: 1,
  organizer_id: 7,
  title: 'Lagos Jazz Night',
  start_datetime: '2026-12-01T19:00:00',
  end_datetime: '2026-12-01T23:00:00',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Lagos',
  status: 'published',
  category: 'Music',
  capacity: 200,
  total_available: 160,
  total_sold: 40,
  min_price: 50,
  max_price: 150,
  popularity: 40,
  availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  ...overrides,
});

describe('CalendarGrid react-big-calendar wiring', () => {
  it('passes dayPropGetter/eventPropGetter (not dayProp/eventProp) and selectable', () => {
    render(<CalendarGrid events={toCalendarGridEvents([apiEvent()])} />);
    const props = captured.props!;
    expect(typeof props.dayPropGetter).toBe('function');
    expect(typeof props.eventPropGetter).toBe('function');
    expect(props.dayProp).toBeUndefined();
    expect(props.eventProp).toBeUndefined();
    // Without selectable, react-big-calendar never fires onSelectSlot.
    expect(props.selectable).toBe(true);
    expect(props.titleAccessor).toBe('title');
    expect(props.startAccessor).toBe('start');
    expect(props.endAccessor).toBe('end');
    expect(props.events[0].start).toBeInstanceOf(Date);
    expect(props.events[0].title).toBe('Lagos Jazz Night');
  });

  it('styles days by best availability_status and leaves empty days unstyled', () => {
    const events = toCalendarGridEvents([
      apiEvent({ id: 1, availability_status: 'sold_out', total_available: 0 }),
      apiEvent({ id: 2, availability_status: 'low_stock', total_available: 3 }),
    ]);
    render(<CalendarGrid events={events} />);
    const { dayPropGetter, eventPropGetter } = captured.props!;

    const busyDay = dayPropGetter(new Date(2026, 11, 1));
    expect(busyDay.className).toBe('calendar-day--low_stock');
    expect(busyDay.style.borderLeft).toContain('#f59e0b');
    expect(dayPropGetter(new Date(2026, 11, 2))).toEqual({});

    expect(eventPropGetter(events[0], events[0].start, events[0].end, false).style)
      .toMatchObject({ textDecoration: 'line-through' });
    expect(eventPropGetter(events[1], events[1].start, events[1].end, false).style)
      .toMatchObject({ color: '#d97706' });
  });

  it('forwards event selection, slot selection (local date), view, and navigation', () => {
    const onSelectEvent = vi.fn();
    const onDateSelect = vi.fn();
    const onViewChange = vi.fn();
    const onNavigate = vi.fn();
    const events = toCalendarGridEvents([apiEvent()]);
    render(
      <CalendarGrid
        events={events}
        onSelectEvent={onSelectEvent}
        onDateSelect={onDateSelect}
        onViewChange={onViewChange}
        onNavigate={onNavigate}
      />,
    );
    const props = captured.props!;
    act(() => props.onSelectEvent(events[0]));
    expect(onSelectEvent).toHaveBeenCalledWith(events[0]);

    act(() => props.onSelectSlot({ start: new Date(2026, 11, 1, 0, 30), end: new Date(), action: 'click' }));
    expect(onDateSelect).toHaveBeenCalledWith('2026-12-01');

    act(() => props.onView('week'));
    expect(onViewChange).toHaveBeenCalledWith('week');

    const next = new Date(2027, 0, 1);
    act(() => props.onNavigate(next));
    expect(onNavigate).toHaveBeenCalledWith(next);
  });

  it('shows no duplicate empty note or legend when empty; page owns empty state', () => {
    render(<CalendarGrid events={[]} />);
    expect(screen.queryByText(/no published events in this period/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/availability legend/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('rbc')).toBeInTheDocument();
  });

  it('single toolbar switcher: Today/Back/Next, label, one Month/Week/Day group', () => {
    const onNavigate = vi.fn();
    const onView = vi.fn();
    render(<CalendarGrid events={toCalendarGridEvents([apiEvent()])} />);
    expect(screen.getByLabelText(/availability legend/i)).toBeInTheDocument();
    const Toolbar = captured.props!.components.toolbar;
    render(<Toolbar label="December 2026" view="month" onNavigate={onNavigate} onView={onView} />);
    expect(screen.getByText('December 2026')).toBeInTheDocument();
    expect(screen.getAllByRole('radio', { name: 'Month' })).toHaveLength(1);
    expect(screen.getAllByRole('radio', { name: 'Week' })).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'Month' })).toHaveAttribute('aria-checked', 'true');
    screen.getByRole('button', { name: 'Today' }).click();
    expect(onNavigate).toHaveBeenCalledWith('TODAY');
    screen.getByRole('button', { name: /previous period/i }).click();
    expect(onNavigate).toHaveBeenCalledWith('PREV');
    screen.getByRole('radio', { name: 'Week' }).click();
    expect(onView).toHaveBeenCalledWith('week');
  });

  it('marks today in dayPropGetter and month header', () => {
    render(<CalendarGrid events={[]} />);
    const today = new Date();
    const props = captured.props!;
    expect(props.dayPropGetter(today).className).toContain('calendar-day--today');
    const Header = props.components.month.dateHeader;
    render(<Header label={String(today.getDate())} date={today} />);
    expect(screen.getByText('Today')).toBeInTheDocument();
  });
});
