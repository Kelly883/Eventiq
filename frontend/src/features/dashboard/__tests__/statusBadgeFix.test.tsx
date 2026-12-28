import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { normalizeEvent, normalizeEventStatus } from '../hooks/useEvents';
import { normalizeMetrics } from '../hooks/useDashboardMetrics';
import { DashboardEventCard } from '../components/DashboardEventCard';
// @ts-expect-error plain JSX component
import { StatusBadge } from '../../admin/components/common/StatusBadge';
// @ts-expect-error plain JSX component
import { EventFilters } from '../../admin/components/events/EventFilters';
// @ts-expect-error plain JSX component
import { EventDetailsPanel } from '../../admin/components/events/EventDetailsPanel';

vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));
vi.mock('../../venue-staff/components/VenueStaffManager', () => ({
  default: () => null,
}));

const future = '2027-01-16T18:00:00Z';

describe('event status badge mapping', () => {
  it('maps every stored status accurately and never defaults to active', () => {
    expect(normalizeEventStatus('pending_review', future, future)).toBe('pending_review');
    expect(normalizeEventStatus('draft', future, future)).toBe('draft');
    expect(normalizeEventStatus('published', future, future)).toBe('published');
    expect(normalizeEventStatus('live', future, future)).toBe('published');
    expect(normalizeEventStatus('flagged', future, future)).toBe('flagged');
    expect(normalizeEventStatus('cancelled', future, future)).toBe('cancelled');
    expect(normalizeEventStatus('archived', future, future)).toBe('completed');
    expect(normalizeEventStatus('mystery', future, future)).toBe('unknown');
    expect(normalizeEventStatus(undefined, future, future)).toBe('unknown');
    expect(normalizeEvent({ id: 13, title: 'Lagos Sunset Live', raw_status: 'pending_review', status: 'live', startDatetime: future }).status)
      .toBe('pending_review');
  });

  it('card badges pending review, not Active', () => {
    render(<DashboardEventCard event={{ id: 13, title: 'Lagos Sunset Live', status: 'pending_review', startDate: future }} isExpanded={false} onToggle={vi.fn()} />);
    expect(screen.getByText('Pending admin review')).toBeInTheDocument();
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
  });

  it('metrics keep active separate from pending review', () => {
    const metrics = normalizeMetrics({ metrics: { totalEvents: 1, eventsPublished: 0, activeEvents: 0, pendingReviewEvents: 1, draftEvents: 0 } });
    expect(metrics.activeEvents).toBe(0);
    expect(metrics.pendingReviewEvents).toBe(1);
  });

  it('admin badge, filter and approve action recognize pending review', () => {
    render(<>
      <StatusBadge status="pending_review" />
      <EventFilters filters={{ search: '', status: 'pending_review' }} onFiltersChange={vi.fn()} />
      <EventDetailsPanel event={{ id: 13, title: 'Lagos Sunset Live', status: 'pending_review', organizerName: 'kelechi', ticketsSold: 0, attendeeCount: 0, revenue: 0 }} onApprove={vi.fn()} onFlag={vi.fn()} onCancel={vi.fn()} />
    </>);
    expect(screen.getAllByText(/pending review/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('option', { name: 'Pending review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve & publish/i })).toBeInTheDocument();
    expect(screen.getByText(/not publicly visible or on sale yet/i)).toBeInTheDocument();
  });
});
