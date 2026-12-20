// Dashboard Hooks
export { useDashboardPreferences } from './useDashboardPreferences';
export {
  useDashboardMetrics,
  useSalesActivity,
  useSalesActivitySSE,
  normalizeMetrics,
  normalizeTrend,
  normalizeActivity,
  toActivityQueryParams,
} from './useDashboardMetrics';
export {
  useEvents,
  useEventDetail,
  useCreateEvent,
  useUpdateEvent,
  useDeleteEvent,
  usePrefetchEvent,
  normalizeEvent,
  normalizeEventDetail,
  normalizeEventListFilters,
  toEventListParams,
} from './useEvents';
export { useReducedMotion } from './useReducedMotion';
