import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'jest-axe'
import { vi } from 'vitest'
import EventCard from '../EventCard'
import type { Event } from '../../types/shared'

vi.mock('../../../../lib/api', () => ({
  api: {
    post: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue({ data: {} }),
    put: vi.fn().mockResolvedValue({}),
    patch: vi.fn().mockResolvedValue({}),
  },
}))

// Real API contract: EventResource snake_case fields (venue_name,
// start_datetime, ticket_tiers[].quantity/sold_count/available_count).
const mockEvent = {
  id: 1,
  title: 'Lagos Jazz Night',
  category: 'Music',
  banner_image_url: 'https://example.com/image.jpg',
  venue_name: 'Eko Convention Centre',
  start_datetime: '2026-12-01T19:00:00Z',
  capacity: 200,
  ticket_tiers: [
    {
      id: 11,
      name: 'General Admission',
      price: 5000,
      currency: 'NGN',
      quantity: 200,
      sold_count: 40,
      available_count: 160,
    },
  ],
} as unknown as Event

const withTier = (available: number, total = 200): Event =>
  ({
    ...mockEvent,
    ticket_tiers: [
      {
        id: 11,
        name: 'General Admission',
        price: 5000,
        currency: 'NGN',
        quantity: total,
        sold_count: total - available,
        available_count: available,
      },
    ],
  }) as unknown as Event

describe('EventCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders event image, title, date, venue, price and availability', () => {
    render(<EventCard event={mockEvent} />)

    expect(screen.getByAltText('Lagos Jazz Night')).toHaveAttribute(
      'src',
      'https://example.com/image.jpg'
    )
    expect(screen.getByText('Lagos Jazz Night')).toBeInTheDocument()
    // Venue renders in both the image overlay and the card body
    expect(screen.getAllByText('Eko Convention Centre')).toHaveLength(2)
    expect(screen.getByText(/Dec 1, 2026/)).toBeInTheDocument()
    expect(screen.getByText('₦5,000.00')).toBeInTheDocument()
    // 160/200 available: green availability badge (PRD step 171)
    expect(screen.getByText('160 tickets left')).toBeInTheDocument()
    expect(screen.queryByText('Sold Out')).not.toBeInTheDocument()
  })

  it('View Event button triggers the onClick callback', () => {
    const onClick = vi.fn()
    render(<EventCard event={mockEvent} onClick={onClick} />)

    fireEvent.click(screen.getByRole('button', { name: /view details for lagos jazz night/i }))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith(mockEvent)
  })

  it('favorite button toggles favorites without opening the event', async () => {
    const onClick = vi.fn()
    const onFavoriteToggle = vi.fn()
    render(<EventCard event={mockEvent} onClick={onClick} onFavoriteToggle={onFavoriteToggle} />)

    fireEvent.click(
      screen.getByRole('button', { name: /add lagos jazz night to favorites/i })
    )
    const removeButton = await screen.findByRole('button', {
      name: /remove lagos jazz night from favorites/i,
    })
    expect(onFavoriteToggle).toHaveBeenCalledWith(1)
    expect(onClick).not.toHaveBeenCalled()
    expect(removeButton).toHaveAttribute('aria-pressed', 'true')
  })

  it('renders the public payload (venue/start_date/image_url aggregates)', () => {
    // GET /events EventPublicResource shape: no venue_name/start_datetime/
    // banner_image_url, tiers reduced to id/name/price/currency/is_available.
    const publicEvent = {
      id: 9,
      title: 'Public Jazz Night',
      venue: 'Freedom Park',
      start_date: '2026-12-05T19:00:00Z',
      image_url: 'https://example.com/public.jpg',
      ticket_price: 7500,
      tickets_remaining: 30,
      capacity: 200,
      ticket_tiers: [
        { id: 21, name: 'General', price: 7500, currency: 'NGN', is_available: true },
      ],
    } as unknown as Event
    render(<EventCard event={publicEvent} />)

    expect(screen.getAllByText('Freedom Park')).toHaveLength(2)
    expect(screen.getByText(/Dec 5, 2026/)).toBeInTheDocument()
    expect(screen.getByText('₦7,500.00')).toBeInTheDocument()
    expect(screen.getByAltText('Public Jazz Night')).toHaveAttribute(
      'src',
      'https://example.com/public.jpg'
    )
    expect(screen.queryByText('Unknown venue')).not.toBeInTheDocument()
    expect(screen.queryByText('Date TBA')).not.toBeInTheDocument()
    expect(screen.queryByText('Sold Out')).not.toBeInTheDocument()
  })

  it('does not fabricate Sold Out when stock data is absent', () => {
    const noStock = {
      ...mockEvent,
      id: 10,
      ticket_tiers: [],
    } as unknown as Event
    render(<EventCard event={noStock} />)
    expect(screen.queryByText('Sold Out')).not.toBeInTheDocument()
    expect(screen.queryByText(/tickets remaining/i)).not.toBeInTheDocument()
  })

  it('shows a skeleton while loading', () => {
    const { container } = render(<EventCard event={mockEvent} loading={true} />)

    const card = screen.getByLabelText('Loading event: Lagos Jazz Night')
    expect(card).toBeInTheDocument()
    expect(card).toHaveAttribute('aria-busy', 'true')
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(screen.queryByText('Lagos Jazz Night')).not.toBeInTheDocument()
  })

  it('handles edge cases: long title, missing image, missing venue, low stock, sold out', () => {
    const longTitle =
      'Extraordinarily Long Annual Event Name That Should Truncate Properly'
    const { unmount } = render(
      <EventCard event={{ ...mockEvent, id: 2, title: longTitle } as Event} />
    )
    // Visible text truncates at 40 chars; full title stays in the tooltip
    const heading = screen.getByRole('heading')
    expect(heading).toHaveTextContent(`${longTitle.slice(0, 40)}...`)
    expect(heading).toHaveAttribute('title', longTitle)
    unmount()

    const noImage = render(
      <EventCard event={{ ...mockEvent, id: 3, banner_image_url: null } as Event} />
    )
    expect(screen.getByAltText('Lagos Jazz Night').getAttribute('src')).toContain('unsplash')
    noImage.unmount()

    const noVenue = render(
      <EventCard event={{ ...mockEvent, id: 4, venue_name: '' } as unknown as Event} />
    )
    expect(screen.getAllByText('Unknown venue').length).toBeGreaterThan(0)
    noVenue.unmount()

    const low = render(<EventCard event={withTier(10)} />)
    expect(screen.getByText('10 tickets left - limited')).toBeInTheDocument()
    low.unmount()

    render(<EventCard event={withTier(0)} />)
    expect(screen.getByText('Sold Out')).toBeInTheDocument()
  })

  it('passes accessibility audit (no nested-interactive)', async () => {
    const { container } = render(
      <EventCard event={mockEvent} onClick={vi.fn()} onFavoriteToggle={vi.fn()} />
    )
    const results = await axe(container)
    expect(results.violations).toEqual([])
  })

  it('has proper keyboard navigation and ARIA attributes', () => {
    render(<EventCard event={mockEvent} onClick={vi.fn()} />)

    // The article is not itself interactive; the View Event button is the
    // keyboard target (native button = Enter/Space activation).
    const viewButton = screen.getByRole('button', {
      name: /view details for lagos jazz night/i,
    })
    expect(viewButton.tagName).toBe('BUTTON')
    viewButton.focus()
    expect(viewButton).toHaveFocus()
  })

  it('activates via the View Event button and card click', () => {
    const onClick = vi.fn()
    const { container } = render(<EventCard event={mockEvent} onClick={onClick} />)

    fireEvent.click(
      screen.getByRole('button', { name: /view details for lagos jazz night/i })
    )
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith(mockEvent)

    fireEvent.click(container.querySelector('article') as HTMLElement)
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('has tooltips for truncated text', () => {
    render(<EventCard event={mockEvent} />)

    expect(screen.getByText('Lagos Jazz Night')).toHaveAttribute('title', 'Lagos Jazz Night')
    const venues = screen.getAllByText('Eko Convention Centre')
    expect(venues.some((v) => v.getAttribute('title') === 'Eko Convention Centre')).toBe(true)
  })
})
