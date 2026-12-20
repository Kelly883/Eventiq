import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
vi.mock('../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from '../../../lib/api';
// @ts-expect-error plain JS feature barrel
import * as feature from '../index.js';
import { eventService } from '../services/eventService.js';
import { formatEvent } from '../utils/eventUtils.js';
// @ts-expect-error plain JS hook
import { useEventList } from '../hooks/useEventList.js';
// @ts-expect-error plain JS hook
import { useCreateEvent } from '../hooks/useCreateEvent.js';
// @ts-expect-error plain JS hook
import { useEditEvent } from '../hooks/useEditEvent.js';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
});

// useEventList is TanStack Query based; it needs a client (retry off so
// error cases settle immediately instead of after backoff).
function queryWrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('event discovery folder structure (PRD step 10)', () => {
  it('feature barrel exports discovery pages, components, hooks, services, utils', () => {
    for (const name of [
      'EventBrowsePage',
      'EventDetailPage',
      'CategoryBrowsePage',
      'EventCard',
      'FilterSidebar',
      'SearchBar',
      'TicketTierCard',
      'Breadcrumb',
      'SocialProof',
      'BottomSheet',
      'useEvents',
      'useEvent',
      'useEventList',
      'useCreateEvent',
      'useEditEvent',
      'useTheme',
      'useKeyboardShortcuts',
      'formatEvent',
      'formatMoney',
      'getCategoryIcon',
      'useEventStore',
    ]) {
      expect(feature[name], name).toBeDefined();
    }
    expect(feature.eventService).toBe(eventService);
    expect(feature.EVENT_STATUS.PUBLISHED).toBe('published');
  });

  it('eventService calls the real public and organizer endpoints', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [] } });
    mockedApi.post.mockResolvedValue({ data: { data: { id: 1 } } });
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 1 } } });
    mockedApi.delete.mockResolvedValue({ data: { message: 'deleted' } });

    await expect(eventService.getPublicEvents({ search: 'jazz' })).resolves.toEqual({ data: [] });
    expect(mockedApi.get).toHaveBeenCalledWith('/events', { params: { search: 'jazz' } });

    await eventService.getPublicEvent(5);
    expect(mockedApi.get).toHaveBeenCalledWith('/events/5');

    await eventService.getRelatedEvents(5);
    expect(mockedApi.get).toHaveBeenCalledWith('/events/5/related');

    await eventService.getCategories();
    expect(mockedApi.get).toHaveBeenCalledWith('/categories');

    await eventService.getList({ page: 2 });
    expect(mockedApi.get).toHaveBeenCalledWith('/organizer/events', { params: { page: 2 } });

    await eventService.create({ title: 'Gig' });
    expect(mockedApi.post).toHaveBeenCalledWith('/organizer/events', { title: 'Gig' });

    await eventService.update(7, { title: 'Gig 2' });
    expect(mockedApi.patch).toHaveBeenCalledWith('/organizer/events/7', { title: 'Gig 2' });

    await eventService.delete(7);
    expect(mockedApi.delete).toHaveBeenCalledWith('/organizer/events/7');
  });

  it('eventService rejects on API failure instead of resolving empty', async () => {
    mockedApi.get.mockRejectedValue(new Error('boom'));
    await expect(eventService.getPublicEvents()).rejects.toThrow('boom');
  });

  it('formatEvent normalizes public payloads and is null-safe', () => {
    expect(formatEvent(null)).toBeNull();
    expect(
      formatEvent({
        id: 5,
        title: 'Lagos Jazz Night',
        category: 'Music',
        image_url: 'https://example.test/a.jpg',
        start_date: '2027-01-01T19:00:00Z',
        end_date: '2027-01-01T23:00:00Z',
        venue: 'Eko Hall',
        venue_address: 'Victoria Island',
        ticket_tiers: [{ id: 1 }],
      }),
    ).toEqual({
      id: 5,
      title: 'Lagos Jazz Night',
      category: { name: 'Music', slug: 'music' },
      image: 'https://example.test/a.jpg',
      start: '2027-01-01T19:00:00Z',
      end: '2027-01-01T23:00:00Z',
      venue: 'Eko Hall',
      venueAddress: 'Victoria Island',
      ticketTiers: [{ id: 1 }],
    });
  });

  it('useEventList loads organizer events with pagination meta', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: [{ id: 1, title: 'Gig' }],
        meta: { current_page: 1, last_page: 1, total: 1, per_page: 15 },
      },
    });
    const { result } = renderHook(() => useEventList(), { wrapper: queryWrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.events).toEqual([{ id: 1, title: 'Gig' }]);
    expect(result.current.meta.total).toBe(1);
    expect(result.current.error).toBeNull();
    expect(mockedApi.get).toHaveBeenCalledWith('/organizer/events', { params: {} });
  });

  it('useEventList surfaces errors instead of fake empty success', async () => {
    mockedApi.get.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useEventList(), { wrapper: queryWrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.events).toEqual([]);
    expect(result.current.error.message).toBe('down');
  });

  it('useCreateEvent / useEditEvent call the API and rethrow failures', async () => {
    mockedApi.post.mockResolvedValue({ data: { data: { id: 9 } } });
    const createHook = renderHook(() => useCreateEvent());
    let created: unknown;
    await act(async () => {
      created = await createHook.result.current.create({ title: 'Gig' });
    });
    expect(created).toEqual({ data: { id: 9 } });
    expect(createHook.result.current.error).toBeNull();

    mockedApi.patch.mockRejectedValue(new Error('invalid'));
    const editHook = renderHook(() => useEditEvent());
    await act(async () => {
      await expect(editHook.result.current.edit(9, { title: '' })).rejects.toThrow('invalid');
    });
    expect(editHook.result.current.error.message).toBe('invalid');
    expect(editHook.result.current.loading).toBe(false);
  });
});
