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
      // Step 198: 30s updates on by default; the toggle is the opt-out.
      autoRefreshEnabled: true,
      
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
      // Session end (logout/expiry/cross-tab): expanded event, filters
      // and in-memory events belong to the previous user. Resetting
      // through set() rewrites the persisted copy to defaults too.
      resetStore: () => set({
        expandedEventId: null,
        events: [],
        filters: { dateRange: 'all', status: 'all', category: 'all', search: '' },
        isActivityFeedVisible: true,
        autoRefreshEnabled: true,
      }),

    }),
    {
      name: 'dashboard-ui-preferences',
      version: 1,
      // v0 persisted autoRefreshEnabled=false as the old default even
      // for users who never touched the toggle, so reset it once to
      // the new default; opting out after this persists normally.
      migrate: (persisted) => ({ ...persisted, autoRefreshEnabled: true }),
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
