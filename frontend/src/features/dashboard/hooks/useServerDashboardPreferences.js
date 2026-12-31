import { useEffect, useRef } from 'react';
import { useDashboardPreferences } from './useDashboardPreferences';
import { useAuthContext } from '../../auth/context/AuthContext';
import {
  fetchDashboardPreferences,
  updateDashboardPreferences,
} from '../services/dashboardService';

/**
 * Server sync for dashboard preferences (step 226).
 *
 * The Zustand store is the UI state (persisted locally); the backend
 * preferences endpoint is the cross-device copy. On mount we load the
 * server copy into the store; afterwards, changes are saved back
 * debounced by 1s. Saves only start after a successful load, so local
 * defaults can never overwrite a server copy we failed to read, and a
 * failed save leaves local state intact (next change retries).
 *
 * Vocabulary mapping is lossy by design: the UI status list
 * (active/completed/cancelled) is richer than the server enum
 * (all/upcoming/past/published/draft), so unmappable statuses are
 * simply not sent rather than stored as a wrong value.
 */
const STATUS_TO_SERVER = { all: 'all', active: 'published', draft: 'draft', completed: 'past' };
const STATUS_FROM_SERVER = { all: 'all', published: 'active', upcoming: 'active', draft: 'draft', past: 'completed' };
const RANGE_TO_SERVER = {
  all: 'all_time', today: 'last_7_days', 'this-week': 'last_7_days',
  'this-month': 'last_30_days', '90d': 'last_90_days',
};
const RANGE_FROM_SERVER = {
  all_time: 'all', last_7_days: 'this-week',
  last_30_days: 'this-month', last_90_days: '90d',
};

export function serverPrefsToStore(prefs) {
  if (!prefs || typeof prefs !== 'object') return null;
  const patch = {};
  if (prefs.expandedEventId !== undefined) patch.expandedEventId = prefs.expandedEventId;
  if (typeof prefs.showActivityFeed === 'boolean') patch.isActivityFeedVisible = prefs.showActivityFeed;
  if (typeof prefs.autoRefreshEnabled === 'boolean') patch.autoRefreshEnabled = prefs.autoRefreshEnabled;
  const filters = {};
  if (STATUS_FROM_SERVER[prefs.defaultEventFilter]) filters.status = STATUS_FROM_SERVER[prefs.defaultEventFilter];
  if (RANGE_FROM_SERVER[prefs.defaultDateRange]) filters.dateRange = RANGE_FROM_SERVER[prefs.defaultDateRange];
  if (Object.keys(filters).length) patch.filters = filters;
  return patch;
}

export function storeToServerPrefs(state) {
  const payload = {
    expanded_event_id: state.expandedEventId != null && /^\d+$/.test(String(state.expandedEventId))
      ? Number(state.expandedEventId) : null,
    show_activity_feed: Boolean(state.isActivityFeedVisible),
    auto_refresh_enabled: Boolean(state.autoRefreshEnabled),
  };
  const status = STATUS_TO_SERVER[state.filters?.status];
  if (status) payload.default_event_filter = status;
  const range = RANGE_TO_SERVER[state.filters?.dateRange];
  if (range) payload.default_date_range = range;
  return payload;
}

export function useServerDashboardPreferences() {
  const { user } = useAuthContext();
  const userId = user?.id != null ? String(user.id) : null;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const loadedRef = useRef(false);
  const lastSavedRef = useRef(null);
  const previousUserIdRef = useRef(undefined);

  useEffect(() => {
    // Bind the whole load/apply/save cycle to the signed-in user.
    // An in-place account switch (cross-tab sign-out/sign-in while
    // this page stays mounted) re-runs this effect: cleanup cancels
    // the previous user's pending save/unsubscribes, the store is
    // reset so the previous organizer's preferences are not shown to
    // the next user, and results/saves captured for a stale user id
    // are dropped instead of overwriting the new user's server copy.
    loadedRef.current = false;
    lastSavedRef.current = null;
    // Reset only on an actual account change (not first mount, where
    // local preferences are this user's offline fallback if the
    // server load fails; logout already reset the store).
    if (previousUserIdRef.current !== undefined
      && previousUserIdRef.current !== userId) {
      useDashboardPreferences.getState().resetStore?.();
    }
    previousUserIdRef.current = userId;

    if (!userId) return undefined;

    const boundUserId = userId;
    const stillBound = () => userIdRef.current === boundUserId;
    let cancelled = false;
    let timer = null;
    let unsubscribe = null;

    fetchDashboardPreferences()
      .then((body) => {
        if (cancelled || !stillBound()) return;
        const patch = serverPrefsToStore(body?.preferences ?? body);
        if (patch) {
          const state = useDashboardPreferences.getState();
          useDashboardPreferences.setState({
            ...patch,
            filters: { ...state.filters, ...(patch.filters ?? {}) },
          });
        }
        loadedRef.current = true;
        lastSavedRef.current = JSON.stringify(
          storeToServerPrefs(useDashboardPreferences.getState()),
        );
        unsubscribe = useDashboardPreferences.subscribe((state) => {
          if (!stillBound()) return;
          const payload = storeToServerPrefs(state);
          const key = JSON.stringify(payload);
          if (key === lastSavedRef.current) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            if (cancelled || !stillBound()) return;
            updateDashboardPreferences(payload)
              .then(() => { if (stillBound()) lastSavedRef.current = key; })
              .catch(() => { /* local state stands; next change retries */ });
          }, 1000);
        });
      })
      .catch(() => { /* offline/forbidden: local preferences still work */ });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (unsubscribe) unsubscribe();
    };
  }, [userId]);
}
