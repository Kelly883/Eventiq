// Calendar components
export { default as CalendarGrid } from './calendar/CalendarGrid';
export { default as DateHeader } from './calendar/DateHeader';

// Filters: single implementation shared with event discovery (step 171);
// the former calendar-local copies were dead duplicates.
export { default as FilterSidebar } from '../../events/components/FilterSidebar';
export { default as SearchBar } from '../../events/components/SearchBar';
export { default as ViewToggle } from './filters/ViewToggle';

// Events components
export { default as EventCard } from './events/EventCard';
export { default as AvailabilityIndicator } from './events/AvailabilityIndicator';
