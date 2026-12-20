import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { axe } from 'jest-axe'
import { vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { SalesActivityFeed } from '../SalesActivityFeed'

// The feed self-fetches via useSalesActivity (react-query) and subscribes to
// SSE via useSalesActivitySSE; mock both hooks with the SalesActivityItem
// shape the API normalizer produces.
const mockActivities = [
  {
    id: 'act-1',
    eventId: 'evt-1',
    eventName: 'Tech Conference 2024',
    eventInitials: 'TC',
    tier: 'Early Bird',
    tierId: 'tier-1',
    quantity: 2,
    price: 5000,
    totalAmount: 10000,
    buyerEmail: 'buyer@example.com',
    timestamp: new Date().toISOString(),
  },
  {
    id: 'act-2',
    eventId: 'evt-2',
    eventName: 'Music Festival',
    eventInitials: 'MF',
    tier: 'VIP',
    tierId: 'tier-2',
    quantity: 1,
    price: 15000,
    timestamp: new Date(Date.now() - 3600000).toISOString(),
  },
]

vi.mock('../../hooks/useDashboardMetrics', () => ({
  useSalesActivity: () => ({
    data: mockActivities,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
    dataUpdatedAt: 0,
  }),
  useSalesActivitySSE: () => {},
}))

const renderFeed = () =>
  render(
    <MemoryRouter>
      <SalesActivityFeed />
    </MemoryRouter>
  )

describe('SalesActivityFeed', () => {
  it('shows activity items with event badge, tier, quantity, price, timestamp', () => {
    renderFeed()

    const list = within(screen.getByRole('list'))
    expect(list.getByText('Tech Conference 2024')).toBeInTheDocument()
    expect(list.getByText('Early Bird')).toBeInTheDocument()
    // Quantity/price render in both desktop and mobile layouts
    expect(screen.getByText('2 ×')).toBeInTheDocument()
    expect(screen.getAllByText('₦5,000')).toHaveLength(2)
    expect(screen.getAllByText(/less than a minute ago/i).length).toBeGreaterThan(0)

    expect(list.getByText('Music Festival')).toBeInTheDocument()
    expect(list.getByText('VIP')).toBeInTheDocument()
    expect(screen.getAllByText('₦15,000')).toHaveLength(2)
    expect(screen.getAllByText(/about 1 hour ago/i).length).toBeGreaterThan(0)
  })

  it('filters work (by event)', () => {
    renderFeed()

    const eventSelect = screen.getByRole('combobox', { name: /filter by event/i })
    // Options are derived from the loaded activities, valued by event id
    expect(screen.getByRole('option', { name: 'Tech Conference 2024' })).toBeInTheDocument()

    const list = within(screen.getByRole('list'))
    fireEvent.change(eventSelect, { target: { value: 'evt-1' } })
    expect(list.getByText('Tech Conference 2024')).toBeInTheDocument()
    expect(list.queryByText('Music Festival')).not.toBeInTheDocument()

    // Clearing restores both
    fireEvent.change(eventSelect, { target: { value: '' } })
    expect(list.getByText('Music Festival')).toBeInTheDocument()
  })

  it('exports activity to CSV', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:mock-csv')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    let downloadName = ''
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloadName = this.download
      })

    renderFeed()
    fireEvent.click(screen.getByRole('button', { name: /export activity to csv/i }))

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0][0]
    expect(blob.type).toContain('text/csv')
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(downloadName).toMatch(/^activity-export-.*\.csv$/)
    const csv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
    expect(csv).toContain('Event Name,Tier Name,Quantity,Unit Price,Total Amount,Sale Timestamp,Buyer Email')
    expect(csv).toContain('Tech Conference 2024,Early Bird,2,5000,10000')
    expect(csv).toContain('buyer@example.com')
    clickSpy.mockRestore()
  })

  it('passes accessibility audit', async () => {
    const { container } = renderFeed()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has proper keyboard navigation for filter controls', () => {
    renderFeed()

    const eventFilter = screen.getByRole('combobox', { name: /filter by event/i })
    eventFilter.focus()
    expect(eventFilter).toHaveFocus()

    const exportBtn = screen.getByRole('button', { name: /export activity to csv/i })
    expect(exportBtn).not.toBeDisabled()
    exportBtn.focus()
    expect(exportBtn).toHaveFocus()
  })
})
