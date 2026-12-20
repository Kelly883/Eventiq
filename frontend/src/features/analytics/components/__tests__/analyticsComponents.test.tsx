import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import {
  ConversionFunnelChart, FilterPanel, LoadingSkeletons,
  SalesDistributionChart, SalesVelocityChart, TransactionTable,
} from '../AnalyticsCharts';
import MetricCard from '../MetricCard';
import LiveIndicator from '../LiveIndicator.jsx';
// @ts-expect-error jsx components without types
import EventSelector from '../EventSelector.jsx';

describe('step169 analytics components', () => {
  it('MetricCard: no fabricated trend, keyboard activation, format prop', () => {
    const onClick = vi.fn();
    render(<MetricCard label="Revenue" value={10} format={(v) => `NGN ${v}`} onClick={onClick} />);
    expect(screen.getByText('NGN 10')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Trending/)).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('group', { name: 'Revenue' }), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('charts render with data and honest empty states', () => {
    render(
      <>
        <SalesVelocityChart dataPoints={[{ bucket: 'Mon', tickets_sold: 5 }, { bucket: 'Tue', tickets_sold: 7 }]} />
        <SalesDistributionChart distributionData={[]} />
        <ConversionFunnelChart purchases={12} />
      </>,
    );
    expect(screen.getByLabelText(/Sales velocity/)).toBeInTheDocument();
    expect(screen.getByText('No data in this range.')).toBeInTheDocument();
    expect(screen.getByText(/Page views are not tracked yet — 12 purchases/)).toBeInTheDocument();
  });

  it('funnel shows drop-off when view data exists', () => {
    render(<ConversionFunnelChart pageViews={1000} ticketPageViews={400} purchases={100} />);
    expect(screen.getByText(/60% drop-off/)).toBeInTheDocument();
    expect(screen.getByText(/75% drop-off/)).toBeInTheDocument();
  });

  it('TransactionTable sorts, filters, windows large sets', () => {
    const transactions = Array.from({ length: 120 }, (_, i) => ({
      timestamp: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
      tier: i % 2 ? 'VIP' : 'Regular', price: i, currency: 'NGN',
      buyerEmail: `buyer${i}@example.com`, source: 'web',
    }));
    render(<TransactionTable transactions={transactions} />);
    expect(screen.getByText('Transactions (120)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Show more \(70 remaining\)/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter transactions'), { target: { value: 'buyer119@' } });
    expect(screen.getByText('Transactions (1)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter transactions'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^Price/ }));
    const firstRow = screen.getAllByRole('row')[1];
    expect(firstRow).toHaveTextContent('buyer119@example.com');
  });

  it('FilterPanel callbacks and clear', () => {
    const onTierChange = vi.fn(); const onClearFilters = vi.fn(); const onDateRangeChange = vi.fn();
    render(
      <FilterPanel startDate="2026-12-01" endDate="2026-12-31"
        tiers={[{ id: 1, name: 'Regular' }]}
        pricingWindows={[{ id: 9, window_name: 'Flash' }]}
        onTierChange={onTierChange} onClearFilters={onClearFilters}
        onDateRangeChange={onDateRangeChange} onPricingWindowChange={vi.fn()} />,
    );
    fireEvent.click(screen.getByLabelText('Regular'));
    expect(onTierChange).toHaveBeenCalledWith([1]);
    fireEvent.change(screen.getByLabelText('Filter start date'), { target: { value: '2026-12-02' } });
    expect(onDateRangeChange).toHaveBeenCalledWith({ startDate: '2026-12-02', endDate: '2026-12-31' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(onClearFilters).toHaveBeenCalled();
  });

  it('EventSelector comparison mode enforces max 3', () => {
    const onSelectionChange = vi.fn();
    const events = [1, 2, 3, 4].map((id) => ({ id, title: `Event ${id}` }));
    render(<EventSelector events={events} selectedEvents={events.slice(0, 3)} onSelectionChange={onSelectionChange} />);
    expect(screen.getByLabelText('Event 4')).toBeDisabled();
    expect(screen.getByText('3/3 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Event 1'));
    expect(onSelectionChange).toHaveBeenCalledWith(events.slice(1, 3));
  });

  it('LiveIndicator paused state and skeletons', () => {
    render(<><LiveIndicator isLive={false} /><LoadingSkeletons.ChartSkeleton /></>);
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading chart')).toBeInTheDocument();
  });
});
