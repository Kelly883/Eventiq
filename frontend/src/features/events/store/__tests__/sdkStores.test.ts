import { describe, it, expect, beforeEach } from 'vitest';
// @ts-expect-error JS store without types
import { useEventStore } from '../useEventStore';
import { useDashboardPreferences } from '../../../dashboard/hooks/useDashboardPreferences';
import { queryClient, queryCacheProfiles } from '../../../../lib/queryClient';

describe('SDK stores (PRD steps 36-37, 42)', () => {
  beforeEach(() => localStorage.clear());

  it('event filter store persists selections', () => {
    useEventStore.getState().setSearchQuery('lagos');
    useEventStore.getState().setSortBy('price_asc');
    const raw = localStorage.getItem('event-discovery-filters');
    expect(raw).toContain('lagos');
    expect(raw).toContain('price_asc');
    useEventStore.getState().resetFilters();
  });

  it('dashboard preferences persist UI only, never server events', () => {
    useDashboardPreferences.getState().setEvents([{ id: 1, title: 'Secret' }]);
    useDashboardPreferences.getState().setExpandedEventId(1);
    const raw = localStorage.getItem('dashboard-ui-preferences') ?? '';
    expect(raw).not.toContain('Secret');
    expect(raw).toContain('expandedEventId');
  });

  it('query client: 30s default staleTime (step 42), 5min gc, exponential retry', () => {
    const opts = queryClient.getDefaultOptions().queries!;
    expect(opts.staleTime).toBe(30 * 1000);
    expect(opts.gcTime).toBe(5 * 60 * 1000);
    expect(queryCacheProfiles.critical.staleTime).toBe(30 * 1000);
    const delay = opts.retryDelay as (n: number) => number;
    expect(delay(0)).toBe(1000);
    expect(delay(10)).toBe(30000);
  });
});
