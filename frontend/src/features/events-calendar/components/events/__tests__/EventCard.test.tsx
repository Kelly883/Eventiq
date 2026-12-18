import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'jest-axe'
import { vi } from 'vitest'
import EventCard from '../EventCard'
import type { CalendarApiEvent } from '../../../types'

// Exact CalendarEventResource shape (GET /events/public/calendar):
// no bannerUrl, no ticketTiers, organizer.displayName, venue_name,
// start_datetime/end_datetime, min_price, availability_status.
const mockEvent: CalendarApiEvent = {
  id: 1,
  organizer_id: 7,
  title: 'Lagos Jazz Night',
  start_datetime: '2026-12-01T19:00:00',
  end_datetime: '2026-12-01T23:00:00',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Victoria Island, Lagos',
  status: 'published',
  category: 'Music',
  capacity: 200,
  total_available: 160,
  total_sold: 40,
  min_price: 50,
  max_price: 150,
  currency: 'NGN',
  is_free: false,
  popularity: 40,
  availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
}

const withStatus = (
  availability_status: CalendarApiEvent['availability_status'],
  total_available: number,
): CalendarApiEvent => ({ ...mockEvent, availability_status, total_available })

describe('EventCard (Calendar)', () => {
  it('renders title, organizer, venue, datetime, price, and availability from the API shape', () => {
    render(<EventCard event={mockEvent} onClick={() => {}} />)

    expect(screen.getByText('Lagos Jazz Night')).toBeInTheDocument()
    expect(screen.getByText('Amaka Okonkwo')).toBeInTheDocument()
    expect(screen.getByText(/Tue, Dec 1, 2026 · 7:00 PM to 11:00 PM/)).toBeInTheDocument()
    expect(screen.getByText('Eko Convention Centre')).toBeInTheDocument()
    expect(screen.getByText('from ₦50.00')).toBeInTheDocument()
    expect(screen.getByText('160 tickets remaining')).toBeInTheDocument()
    expect(screen.getByText('Music')).toBeInTheDocument()
  })

  it('is clickable and keyboard operable via the View Event button', () => {
    const onClick = vi.fn()
    render(<EventCard event={mockEvent} onClick={onClick} />)

    const viewButton = screen.getByRole('button', {
      name: /view details for lagos jazz night/i,
    })
    viewButton.focus()
    expect(viewButton).toHaveFocus()
    fireEvent.click(viewButton)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('shows backend availability_status values, including unavailable', () => {
    const soldOut = render(
      <EventCard event={withStatus('sold_out', 0)} onClick={() => {}} />,
    )
    expect(screen.getByText('Sold Out')).toBeInTheDocument()
    soldOut.unmount()

    const low = render(
      <EventCard event={withStatus('low_stock', 10)} onClick={() => {}} />,
    )
    expect(screen.getByText('10 tickets remaining')).toBeInTheDocument()
    low.unmount()

    render(<EventCard event={withStatus('unavailable', 0)} onClick={() => {}} />)
    expect(screen.getByText('Tickets unavailable')).toBeInTheDocument()
  })

  it('treats null min_price as Price TBA, not Free; only is_free is Free', () => {
    const tba = render(
      <EventCard event={{ ...mockEvent, min_price: null, max_price: null }} onClick={() => {}} />,
    )
    expect(screen.getByText('Price TBA')).toBeInTheDocument()
    expect(screen.queryByText('Free')).not.toBeInTheDocument()
    tba.unmount()

    // A 0 min_price without is_free must not be relabelled Free.
    const zero = render(
      <EventCard event={{ ...mockEvent, min_price: 0, is_free: false }} onClick={() => {}} />,
    )
    expect(screen.queryByText('Free')).not.toBeInTheDocument()
    expect(screen.getByText('from ₦0.00')).toBeInTheDocument()
    zero.unmount()

    render(
      <EventCard event={{ ...mockEvent, min_price: 0, is_free: true }} onClick={() => {}} />,
    )
    expect(screen.getByText('Free')).toBeInTheDocument()
  })

  it('formats price with the API currency, not a hardcoded naira sign', () => {
    const usd = render(
      <EventCard event={{ ...mockEvent, currency: 'USD' }} onClick={() => {}} />,
    )
    expect(screen.getByText('from $50.00')).toBeInTheDocument()
    usd.unmount()

    render(<EventCard event={{ ...mockEvent, currency: null }} onClick={() => {}} />)
    expect(screen.getByText('from 50.00')).toBeInTheDocument()
  })

  it('handles null organizer and venue from the resource', () => {
    render(
      <EventCard
        event={{ ...mockEvent, organizer: null, venue_name: null, venue_address: null, category: null }}
        onClick={() => {}}
      />,
    )
    expect(screen.getByText('Organizer')).toBeInTheDocument()
    expect(screen.getByText('Venue TBA')).toBeInTheDocument()
  })

  it('falls back to venue_address when venue_name is null', () => {
    render(
      <EventCard event={{ ...mockEvent, venue_name: null }} onClick={() => {}} />,
    )
    expect(screen.getByText('Victoria Island, Lagos')).toBeInTheDocument()
  })

  it('passes accessibility audit', async () => {
    const { container } = render(<EventCard event={mockEvent} onClick={() => {}} />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
