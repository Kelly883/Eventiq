import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { DashboardEventCard } from '../DashboardEventCard';
import { DashboardHeader } from '../dashboard/DashboardHeader';

vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));

const event = {
  id: 7, title: 'Lagos Live', status: 'published', startDate: '2026-12-20',
  venueName: 'Eko Hall', revenue: 50000, attendeeCount: 40,
  ticketsSold: 40, ticketsTotal: 100,
};

describe('step170 dashboard components', () => {
  it('EventCard shows status/progress/revenue/attendees and action callbacks', () => {
    const onToggle = vi.fn(); const onEditEvent = vi.fn();
    render(
      <DashboardEventCard event={event} isExpanded={false} onToggle={onToggle}
        onViewAnalytics={vi.fn()} onManageInventory={vi.fn()} onEditEvent={onEditEvent} />,
    );
    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByText('40')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit event' }));
    expect(onEditEvent).toHaveBeenCalledTimes(1);
    // Keyboard: Enter on the native toggle button fires click once —
    // the component must not also toggle from its keydown handler.
    const toggle = screen.getByRole('button', { name: /Event ID: 7/ });
    fireEvent.keyDown(toggle, { key: 'Enter' });
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('EventCard missing status is not relabelled Active; no banner shows fallback', () => {
    render(<DashboardEventCard event={{ ...event, status: undefined }} isExpanded={false} onToggle={vi.fn()} />);
    expect(screen.getByText('Unknown status')).toBeInTheDocument();
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
  });

  it('DashboardHeader: create, filters, paused live state', () => {
    const onCreateEvent = vi.fn(); const onFilterChange = vi.fn(); const onDateRangeChange = vi.fn();
    render(
      <MemoryRouter>
        <DashboardHeader user={{ name: 'Kelechi' }} isLive={false}
          onCreateEvent={onCreateEvent} onFilterChange={onFilterChange}
          onDateRangeChange={onDateRangeChange} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Paused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Create new event/ }));
    expect(onCreateEvent).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'concert' } });
    expect(onFilterChange).toHaveBeenCalledWith('concert');
    fireEvent.change(screen.getByLabelText('Select date range'), { target: { value: '30d' } });
    expect(onDateRangeChange).toHaveBeenCalledWith(expect.objectContaining({ from: expect.any(Date), to: expect.any(Date) }));
  });
});
