// PRD 232/233: no duplicate check-in state layer. Authoritative state:
// offlineSyncStore (Zustand, encrypted IndexedDB queue + sync) in
// features/offline, useVenueEvent here, TanStack Query in pages.
export { useVenueEvent, isValidEventId } from './useVenueEvent';
export { useCheckInStats } from './useCheckInStats';
