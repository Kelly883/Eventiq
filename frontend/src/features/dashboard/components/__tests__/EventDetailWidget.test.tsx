import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import EventDetailWidget from '../EventDetailWidget'

// The widget loads its event through useEventDetail (react-query); mock the
// hook so the test exercises rendering/callbacks without a QueryClient/API.
const mockEvent = {
  id: 'event-1',
  title: 'Tech Conference 2024',
  desc: 'A tech conference',
  bannerUrl: '/images/banner.jpg',
  status: 'live',
  startDate: '2024-03-15',
  endDate: '2024-03-17',
  venueName: 'Convention Center',
  revenue: 500000,
  attendeeCount: 250,
  ticketsSold: 250,
  ticketsTotal: 500,
  organizerName: 'John Doe',
  category: 'Conference',
  tiers: [
    { tier: 'Early Bird', sold: 100, capacity: 200, price: 5000 },
    { tier: 'Regular', sold: 100, capacity: 300, price: 8000 },
  ],
  pricing_timeline: [
    { label: 'Early Bird', price: 5000, date: '2024-01-01' },
    { label: 'Regular', price: 8000, date: '2024-02-01' },
  ],
}

vi.mock('../../hooks/useEvents', () => ({
  useEventDetail: () => ({ data: mockEvent, isLoading: false, isError: false }),
}))

const renderWidget = (props: Partial<React.ComponentProps<typeof EventDetailWidget>> = {}) =>
  render(
    <MemoryRouter>
      <EventDetailWidget eventId="event-1" {...props} />
    </MemoryRouter>
  )

describe('EventDetailWidget', () => {
  it('shows event info, tier breakdown, and pricing timeline', () => {
    renderWidget()

    // Event information block (title/description/organizer are not rendered
    // by the current widget; it shows id/status/venue/date)
    expect(screen.getByText('Event Details')).toBeInTheDocument()
    expect(screen.getByText('event-1')).toBeInTheDocument()
    expect(screen.getByText('Published')).toBeInTheDocument() // status "live" label
    expect(screen.getByText('Convention Center')).toBeInTheDocument()
    expect(screen.getByText('2024-03-15')).toBeInTheDocument()

    // Tier breakdown (names appear in both tier list and pricing timeline)
    expect(screen.getAllByText('Early Bird')).toHaveLength(2)
    expect(screen.getAllByText('Regular')).toHaveLength(2)
    expect(screen.getByText('100/200')).toBeInTheDocument()
    expect(screen.getByText('100/300')).toBeInTheDocument()
    // Tier revenue = price * sold
    expect(screen.getByText(/≈ ₦500,000 gross/)).toBeInTheDocument()
    expect(screen.getByText(/≈ ₦800,000 gross/)).toBeInTheDocument()

    // Pricing timeline prices
    expect(screen.getByText('₦5,000')).toBeInTheDocument()
    expect(screen.getByText('₦8,000')).toBeInTheDocument()
  })

  it('buttons navigate to the correct pages', () => {
    const onViewAnalytics = vi.fn()
    const onManageInventory = vi.fn()
    const onEditEvent = vi.fn()

    renderWidget({ onViewAnalytics, onManageInventory, onEditEvent })

    fireEvent.click(screen.getByRole('button', { name: /view full analytics/i }))
    expect(onViewAnalytics).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /manage inventory/i }))
    expect(onManageInventory).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: /edit event/i }))
    expect(onEditEvent).toHaveBeenCalledTimes(1)
  })

  it('prompts to select an event when no eventId is given', () => {
    render(
      <MemoryRouter>
        <EventDetailWidget />
      </MemoryRouter>
    )
    expect(screen.getByText(/No event selected/)).toBeInTheDocument()
  })
})
