import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'
import MetricCard from '../../../analytics/components/MetricCard'
import { axe } from 'jest-axe'

const mockValue = 12345
const mockLabel = 'Total Revenue'

describe('MetricCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders with default values', () => {
    render(<MetricCard label={mockLabel} />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('renders with custom value', () => {
    render(<MetricCard label={mockLabel} value={mockValue} />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    expect(screen.getByText('12,345')).toBeInTheDocument()
  })

  it('renders with currency NGN', () => {
    render(<MetricCard label={mockLabel} value={mockValue} currency="NGN" />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    expect(screen.getByText('₦12,345')).toBeInTheDocument()
  })

  it('renders with currency USD', () => {
    render(<MetricCard label={mockLabel} value={mockValue} currency="USD" />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    expect(screen.getByText('US$12,345')).toBeInTheDocument()
  })

  it('renders with onClick handler', () => {
    const onClick = vi.fn()
    render(<MetricCard label={mockLabel} value={mockValue} onClick={onClick} />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()

    const card = screen.getByRole('group', { name: mockLabel })
    expect(card).toHaveAttribute('tabIndex', '0')
    fireEvent.click(card)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('renders with trend up', () => {
    render(<MetricCard label={mockLabel} value={mockValue} trendDirection="up" trendPercentage="+10%" />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    const trendBadge = screen.getByLabelText('Trending up by +10%')
    expect(trendBadge).toHaveTextContent('↑')
    expect(trendBadge).toHaveTextContent('+10%')
  })

  it('renders with trend down', () => {
    render(<MetricCard label={mockLabel} value={mockValue} trendDirection="down" trendPercentage="-5%" />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    const trendBadge = screen.getByLabelText('Trending down by -5%')
    expect(trendBadge).toHaveTextContent('↓')
    expect(trendBadge).toHaveTextContent('-5%')
  })

  it('renders with trend neutral', () => {
    render(<MetricCard label={mockLabel} value={mockValue} trendDirection="neutral" />)
    expect(screen.getByText(mockLabel)).toBeInTheDocument()
    const trendBadge = screen.getByLabelText('Trending flat by 0')
    expect(trendBadge).toHaveTextContent('→')
    expect(trendBadge).toHaveTextContent('0')
  })

  it('shows skeleton while loading', () => {
    render(<MetricCard label={mockLabel} loading={true} />)

    const card = screen.getByRole('group', { name: mockLabel })
    expect(card).toHaveAttribute('aria-busy', 'true')
    expect(card.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(screen.queryByText(mockLabel)).not.toBeInTheDocument()
  })

  it('formats value without currency', () => {
    render(<MetricCard label={mockLabel} value={mockValue} />)
    expect(screen.getByText('12,345')).toBeInTheDocument()
  })

  it('handles null value', () => {
    render(<MetricCard label={mockLabel} value={null} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('handles undefined value', () => {
    render(<MetricCard label={mockLabel} value={undefined} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('handles empty string value', () => {
    render(<MetricCard label={mockLabel} value={''} />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('passes accessibility audit', async () => {
    const { container } = render(<MetricCard label={mockLabel} value={mockValue} onClick={vi.fn()} />)
    expect(screen.getByRole('group', { name: mockLabel })).toBeInTheDocument()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})