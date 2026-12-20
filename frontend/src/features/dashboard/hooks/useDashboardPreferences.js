import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const useDashboardPreferences = create(
  persist(
    (set) => ({
      expandedEventId: null,
      events: [],
      filters: {
        dateRange: 'all',
        status: 'all',
        category: 'all',
        search: '',
      },
      isActivityFeedVisible: true,
      autoRefreshEnabled: false,
      
      setExpandedEventId: (eventId) => set({ expandedEventId: eventId }),
      setEvents: (events) => set({ events }),
      setFilters: (newFilters) => set((state) => ({ 
        filters: { ...state.filters, ...newFilters } 
      })),
      toggleActivityFeed: () => set((state) => ({ 
        isActivityFeedVisible: !state.isActivityFeedVisible 
      })),
      setActivityFeedVisible: (visible) => set({ isActivityFeedVisible: visible }),
      setAutoRefreshEnabled: (enabled) => set({ autoRefreshEnabled: Boolean(enabled) }),
      toggleAutoRefresh: () => set((state) => ({ autoRefreshEnabled: !state.autoRefreshEnabled })),
      
    }),
    {
      name: 'dashboard-ui-preferences',
      // UI preferences only — never persist server data (events) to
      // localStorage: stale on reload and needlessly exposes organizer data.
      partialize: (state) => ({
        expandedEventId: state.expandedEventId,
        filters: state.filters,
        isActivityFeedVisible: state.isActivityFeedVisible,
        autoRefreshEnabled: state.autoRefreshEnabled,
      }),
    }
  )
);
