import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from '../../../../lib/api';
import {
  createOrganizerEvent,
  deleteOrganizerEvent,
  fetchDashboardActivityFeed,
  fetchDashboardEventDetail,
  fetchDashboardEvents,
  fetchDashboardMetrics,
  fetchDashboardPreferences,
  updateDashboardPreferences,
  updateOrganizerEvent,
} from '../dashboardService';

const mocked = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  mocked.get.mockResolvedValue({ data: { ok: true } } as never);
  mocked.post.mockResolvedValue({ data: { ok: true } } as never);
  mocked.put.mockResolvedValue({ data: { ok: true } } as never);
  mocked.patch.mockResolvedValue({ data: { ok: true } } as never);
  mocked.delete.mockResolvedValue({ data: { ok: true } } as never);
});

describe('dashboardService', () => {
  it('calls the metrics endpoint with range/category params', async () => {
    await expect(
      fetchDashboardMetrics({ dateRange: 'last_7_days', category: 'music' }),
    ).resolves.toEqual({ ok: true });
    expect(mocked.get).toHaveBeenCalledWith('/organizer/dashboard/metrics', {
      params: { dateRange: 'last_7_days', category: 'music' }, timeout: 10_000,
    });
  });

  it('calls the paginated events and activity-feed endpoints', async () => {
    await fetchDashboardEvents({ page: 2, perPage: 20, status: 'published' });
    expect(mocked.get).toHaveBeenCalledWith('/organizer/dashboard/events', {
      params: { page: 2, perPage: 20, status: 'published' }, timeout: 10_000,
    });

    await fetchDashboardActivityFeed({ eventId: '7', limit: 50 });
    expect(mocked.get).toHaveBeenCalledWith(
      '/organizer/dashboard/activity-feed',
      { params: { eventId: '7', limit: 50 }, timeout: 10_000 },
    );
  });

  it('encodes ids in detail/update/delete paths', async () => {
    await fetchDashboardEventDetail('7/../preferences');
    expect(mocked.get).toHaveBeenCalledWith(
      '/organizer/dashboard/events/7%2F..%2Fpreferences',
      { timeout: 10_000 },
    );

    await updateOrganizerEvent('a/b', { title: 'x' });
    expect(mocked.put).toHaveBeenCalledWith('/organizer/events/a%2Fb', {
      title: 'x',
    });

    await deleteOrganizerEvent(9);
    expect(mocked.delete).toHaveBeenCalledWith('/organizer/events/9');
  });

  it('reads and patches preferences with the snake-case payload', async () => {
    await fetchDashboardPreferences();
    expect(mocked.get).toHaveBeenCalledWith(
      '/organizer/dashboard/preferences',
      { timeout: 10_000 },
    );

    await updateDashboardPreferences({
      show_activity_feed: false,
      expanded_event_id: null,
    });
    expect(mocked.patch).toHaveBeenCalledWith(
      '/organizer/dashboard/preferences',
      { show_activity_feed: false, expanded_event_id: null },
    );
  });

  it('creates organizer events', async () => {
    await createOrganizerEvent({ title: 'Lagos Jazz' });
    expect(mocked.post).toHaveBeenCalledWith('/organizer/events', {
      title: 'Lagos Jazz',
    });
  });
});
