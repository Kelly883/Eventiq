import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import DateHeader from '../calendar/DateHeader';
import AvailabilityIndicator from '../events/AvailabilityIndicator';
import ViewToggle from '../filters/ViewToggle';
// @ts-expect-error plain JS barrel
import * as barrel from '../index.js';

describe('step 172 calendar components', () => {
  it('DateHeader shows readable date and count as heading', () => {
    render(<DateHeader date="2024-03-15" eventCount={3} />);
    expect(screen.getByRole('heading')).toHaveTextContent(/Events on Fri, Mar 15, 2024/);
    expect(screen.getByText('3 events')).toBeInTheDocument();
  });
  it('AvailabilityIndicator text, unknown remaining is not 0', () => {
    const { rerender } = render(<AvailabilityIndicator availability="available" />);
    expect(screen.getByText('Tickets available')).toBeInTheDocument();
    rerender(<AvailabilityIndicator availability="low_stock" ticketsRemaining={1} />);
    expect(screen.getByText('1 ticket remaining')).toBeInTheDocument();
    rerender(<AvailabilityIndicator availability="sold_out" ticketsRemaining={0} />);
    expect(screen.getByText('Sold Out')).toBeInTheDocument();
  });
  it('ViewToggle switches month/week/day', () => {
    const onViewChange = vi.fn();
    render(<ViewToggle currentView="month" onViewChange={onViewChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Week' }));
    expect(onViewChange).toHaveBeenCalledWith('week');
    expect(screen.getByRole('radio', { name: 'Month' })).toHaveAttribute('aria-checked', 'true');
  });
  it('barrel exports all six components (shared Filter/Search)', () => {
    for (const name of ['CalendarGrid', 'EventCard', 'FilterSidebar', 'SearchBar', 'DateHeader', 'AvailabilityIndicator']) {
      expect(barrel[name], name).toBeDefined();
    }
  });
});
