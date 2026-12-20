import { describe, it, expect, beforeEach } from 'vitest';
// @ts-ignore JS store
import { useDashboardPreferences } from '../hooks/useDashboardPreferences';
import { toMetricDateRange, toEventStatusFilter } from '../utils/dashboardFilters';

const initial = {
  expandedEventId: null,
  events: [],
  filters: { dateRange: 'all', status: 'all', category: 'all', search: '' },
  isActivityFeedVisible: true,
  autoRefreshEnabled: false,
};

describe('step 335 organizer dashboard testing gaps', () => {
  beforeEach(() => {
    localStorage.clear();
    useDashboardPreferences.setState(initial);
  });

  it('store setters update selected event, filters (merged) and auto-refresh', () => {
    const s = useDashboardPreferences.getState();
    s.setExpandedEventId(42);
    expect(useDashboardPreferences.getState().expandedEventId).toBe(42);

    s.setFilters({ status: 'upcoming' });
    expect(useDashboardPreferences.getState().filters).toEqual({
      dateRange: 'all', status: 'upcoming', category: 'all', search: '',
    });
    s.setFilters({ dateRange: '7d', search: 'jazz' });
    expect(useDashboardPreferences.getState().filters.status).toBe('upcoming');
    expect(useDashboardPreferences.getState().filters.dateRange).toBe('7d');

    s.toggleAutoRefresh();
    expect(useDashboardPreferences.getState().autoRefreshEnabled).toBe(true);
    s.toggleAutoRefresh();
    expect(useDashboardPreferences.getState().autoRefreshEnabled).toBe(false);
    s.setAutoRefreshEnabled(1 as never);
    expect(useDashboardPreferences.getState().autoRefreshEnabled).toBe(true);

    s.toggleActivityFeed();
    expect(useDashboardPreferences.getState().isActivityFeedVisible).toBe(false);
  });

  it('persisted preferences never include server event data', () => {
    const s = useDashboardPreferences.getState();
    s.setEvents([{ id: 1, title: 'Secret Gala', buyerEmail: 'a@b.co' }]);
    s.setExpandedEventId(1);
    s.setFilters({ status: 'draft' });

    const raw = localStorage.getItem('dashboard-ui-preferences');
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(raw as string).state;
    expect(persisted).not.toHaveProperty('events');
    expect(raw).not.toContain('Secret Gala');
    expect(persisted.expandedEventId).toBe(1);
    expect(persisted.filters.status).toBe('draft');
  });

  it('date-range vocabulary maps to the metrics endpoint contract', () => {
    expect(toMetricDateRange('today')).toBe('last_7_days');
    expect(toMetricDateRange('this-week')).toBe('last_7_days');
    expect(toMetricDateRange('7d')).toBe('last_7_days');
    expect(toMetricDateRange('this-month')).toBe('last_30_days');
    expect(toMetricDateRange('90d')).toBe('last_90_days');
    expect(toMetricDateRange('all')).toBe('all_time');
    expect(toMetricDateRange(null)).toBe('all_time');
    expect(toMetricDateRange(undefined)).toBe('all_time');
    // Unknown persisted values degrade to a valid range, never a 422.
    expect(toMetricDateRange('banana')).toBe('last_30_days');
  });

  it('status filter vocabulary maps to API statuses', () => {
    expect(toEventStatusFilter('active')).toBe('published');
    expect(toEventStatusFilter('draft')).toBe('draft');
    expect(toEventStatusFilter('completed')).toBe('completed');
    expect(toEventStatusFilter('cancelled')).toBe('cancelled');
    expect(toEventStatusFilter('all')).toBeUndefined();
    expect(toEventStatusFilter(null)).toBeUndefined();
  });
});
