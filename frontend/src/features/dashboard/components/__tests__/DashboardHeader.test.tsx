import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { DashboardHeader } from '../dashboard/DashboardHeader'

const renderHeader = (props: Partial<React.ComponentProps<typeof DashboardHeader>> = {}) =>
  render(
    <MemoryRouter>
      <DashboardHeader
        user={{ name: 'John Doe' }}
        filterOptions={[
          { value: 'all', label: 'All Events' },
          { value: 'concert', label: 'Concerts' },
          { value: 'summit', label: 'Summits' },
          { value: 'workshop', label: 'Workshops' },
        ]}
        {...props}
      />
    </MemoryRouter>
  )

describe('DashboardHeader', () => {
  it('shows greeting, Create New Event button, filter dropdown, date range picker, and live indicator', () => {
    renderHeader()

    // Greeting uses the first name only
    expect(screen.getByRole('heading', { name: /,\s*John$/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /create new event/i })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /filter by category/i })).toHaveValue('all')
    expect(screen.getByRole('option', { name: 'Concerts' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /select date range/i })).toBeInTheDocument()
    expect(screen.getByLabelText('Live')).toBeInTheDocument()
  })

  it('filter dropdown and date range picker callbacks fire', () => {
    const onFilterChange = vi.fn()
    const onDateRangeChange = vi.fn()
    renderHeader({ onFilterChange, onDateRangeChange })

    fireEvent.change(screen.getByRole('combobox', { name: /filter by category/i }), {
      target: { value: 'concert' },
    })
    expect(onFilterChange).toHaveBeenCalledWith('concert')

    fireEvent.change(screen.getByRole('combobox', { name: /select date range/i }), {
      target: { value: '30d' },
    })
    expect(onDateRangeChange).toHaveBeenCalledTimes(1)
    const range = onDateRangeChange.mock.calls[0][0] as { from: Date; to: Date }
    expect(range.from).toBeInstanceOf(Date)
    expect(range.to).toBeInstanceOf(Date)
    const days = (range.to.getTime() - range.from.getTime()) / 86_400_000
    expect(days).toBeGreaterThan(29)
    expect(days).toBeLessThan(31)
  })

  it('reflects a controlled filterValue (persisted category)', () => {
    renderHeader({ filterValue: 'summit' })
    expect(screen.getByRole('combobox', { name: /filter by category/i })).toHaveValue('summit')
  })

  it('Create New Event button fires onCreateEvent when provided', () => {
    const onCreateEvent = vi.fn()
    renderHeader({ onCreateEvent })

    fireEvent.click(screen.getByRole('button', { name: /create new event/i }))
    expect(onCreateEvent).toHaveBeenCalledTimes(1)
  })
})
