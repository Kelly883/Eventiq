import type { CalendarApiEvent } from '../types';

export declare const eventsCalendarService: {
  fetchCalendarEvents: (
    visibleDate?: Date,
    filters?: Record<string, unknown>,
  ) => Promise<CalendarApiEvent[]>;
  fetchDayEvents: (
    date: Date | string,
    filters?: Record<string, unknown>,
  ) => Promise<CalendarApiEvent[]>;
  fetchEventRange: (
    startDate: Date | string,
    endDate: Date | string,
    filters?: Record<string, unknown>,
  ) => Promise<CalendarApiEvent[]>;
  applyFilters: (
    visibleDate: Date,
    filters?: Record<string, unknown>,
  ) => Promise<CalendarApiEvent[]>;
};
