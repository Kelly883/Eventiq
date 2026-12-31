import React, { useState, useCallback, useEffect } from 'react';
import LiveIndicator from '@/features/analytics/components/LiveIndicator';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from '../ErrorBoundary';

const useOnlineStatus = () => {
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return { isOnline };
};

interface DashboardHeaderProps {
  user?: { name?: string | null } | null;
  /**
   * 'organizer' (default): sales copy, Create Event, category/date
   * filters. 'attendee': ticket copy and Browse/My Tickets actions —
   * pure attendees must never see Create Event (it led straight to an
   * Access Denied page) or organizer filters.
   */
  variant?: 'organizer' | 'attendee';
  onFilterChange?: (filter: string) => void;
  onDateRangeChange?: (range: { from: Date; to: Date }) => void;
  onCreateEvent?: () => void;
  /** Categories present in the organizer's events; falls back to a static list. */
  filterOptions?: { value: string; label: string }[];
  /** Controlled category value (e.g. persisted filter); uncontrolled if omitted. */
  filterValue?: string;
  /** Controlled date-range value in page vocabulary (all/today/this-month/90d). */
  dateRangeValue?: string;
  /** Auto-refresh state for the live badge; defaults to live (feed polls/SSE). */
  isLive?: boolean;
  lastUpdatedAt?: string | number | Date;
}

const DEFAULT_EVENT_FILTERS = [
  { value: 'all', label: 'All Events' },
  { value: 'concert', label: 'Concerts' },
  { value: 'summit', label: 'Summits' },
  { value: 'workshop', label: 'Workshops' },
] as const;

const DATE_RANGES = [
  { value: '', label: 'All time' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
] as const;

const getGreeting = (): string => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};

const rangeFor = (value: string): { from: Date; to: Date } => {
  const to = new Date();
  if (value === '') return { from: new Date(2000, 0, 1), to };
  const days = value === '7d' ? 7 : value === '30d' ? 30 : 90;
  const from = new Date();
  from.setDate(from.getDate() - days);
  from.setHours(0, 0, 0, 0);
  return { from, to };
};

export const DashboardHeader = ({
  user,
  variant = 'organizer',
  onFilterChange,
  onDateRangeChange,
  onCreateEvent,
  filterOptions,
  filterValue,
  dateRangeValue,
  isLive = true,
  lastUpdatedAt,
}: DashboardHeaderProps) => {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const isAttendee = variant === 'attendee';
  const { isOnline } = useOnlineStatus();
  const firstName = user?.name?.split(' ')[0] || 'there';
  const greeting = getGreeting();

  const [selectedFilter, setSelectedFilter] = useState('all');
  const [selectedRange, setSelectedRange] = useState('');
  const controlledRange = dateRangeValue === undefined ? undefined
    : dateRangeValue === 'today' || dateRangeValue === 'this-week' ? '7d'
    : dateRangeValue === 'this-month' ? '30d'
    : dateRangeValue === '90d' ? '90d' : '';

  const eventFilters = filterOptions?.length ? filterOptions : DEFAULT_EVENT_FILTERS;
  // Controlled when the parent owns the category (persisted filters);
  // guard against a value with no matching option yet.
  const effectiveFilter =
    filterValue !== undefined
      ? eventFilters.some((option) => option.value === filterValue)
        ? filterValue
        : 'all'
      : selectedFilter;

  const handleCreateEvent = useCallback(() => {
    if (onCreateEvent) {
      onCreateEvent();
      return;
    }
    navigate('/organizer/events/create');
  }, [navigate, onCreateEvent]);

  const handleFilterChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setSelectedFilter(value);
      onFilterChange?.(value);
    },
    [onFilterChange],
  );

  const handleDateRangeChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const value = e.target.value;
      setSelectedRange(value);
      onDateRangeChange?.(rangeFor(value));
    },
    [onDateRangeChange],
  );

  return (
    <ErrorBoundary
      fallbackRender={(error: Error, reset: () => void) => (
        <div className="bg-white border border-rose-200 rounded-xl p-4" role="alert">
          <div className="flex items-center gap-3">
            <svg className="w-5 h-5 text-rose-500" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
            </svg>
            <div>
              <p className="text-sm text-rose-600">Header failed to load: {error.message}</p>
              <button onClick={reset} className="mt-2 text-xs text-rose-700 underline">Retry</button>
            </div>
          </div>
        </div>
      )}
    >
      <header className={isAttendee
        ? 'relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-indigo-500 p-5 text-white shadow-lg shadow-indigo-200 md:sticky md:top-[76px] md:z-10 md:p-6'
        : 'relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-indigo-500 p-5 text-white shadow-lg shadow-indigo-200 md:p-6'}>
        {(<>
          <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-14 h-44 w-44 rounded-full bg-white/15" />
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-20 right-24 h-40 w-40 rounded-full bg-rose-300/25" />
        </>)}
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className={`break-words text-2xl font-extrabold leading-tight md:text-3xl text-white`}>
              {greeting}, {firstName}
            </h1>
            <p className={`mt-1 max-w-md whitespace-normal break-words text-sm leading-relaxed text-indigo-100`}>
              {isAttendee
                ? t('dashboard.attendeeSubtitle', {
                    defaultValue: 'Your tickets, upcoming events, and account in one place.',
                  })
                : 'Manage your events, track sales, and grow your audience.'}
            </p>
          </div>

          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:items-center">
            <div data-testid="dashboard-status-badges" className="flex flex-row flex-wrap items-center gap-2">
            <span className="w-fit self-start [&>span]:w-fit"><LiveIndicator isLive={isLive} lastUpdatedAt={lastUpdatedAt} /></span>

            {isOnline ? (
              <span className="inline-flex w-fit self-start items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1.5 text-xs font-medium text-emerald-700">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 0012 20.944a12.02 12.02 0 008.382-5.944z" />
                </svg>
                Online
              </span>
            ) : (
              <span className="inline-flex w-fit self-start items-center gap-1 rounded-full bg-rose-100 px-2.5 py-1.5 text-xs font-medium text-rose-700">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18M6 6l12 12" />
                </svg>
                Offline
              </span>
            )}

            </div>
            {isAttendee ? (
              <div data-testid="dashboard-hero-actions" className="grid grid-cols-2 gap-2 sm:flex sm:flex-row">
                <Link
                  to="/events"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 shadow-sm transition-colors hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-white/70"
                >
                  {t('nav.browseEvents', { defaultValue: 'Browse Events' })}
                </Link>
                <Link
                  to="/my-tickets"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/50 bg-white/10 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white/70"
                >
                  {t('nav.myTickets', { defaultValue: 'My Tickets' })}
                </Link>
              </div>
            ) : (
              <>
            <button
              onClick={handleCreateEvent}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-indigo-700 bg-white hover:bg-indigo-50 transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
              aria-label="Create new event"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Create New Event
            </button>

            <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
              <div className="relative flex-1 min-w-[150px]">
                <label htmlFor="header-filter" className="sr-only">Filter by category</label>
                <select
                aria-label="Filter by category"
                  id="header-filter"
                  value={effectiveFilter}
                  onChange={handleFilterChange}
                  className="min-h-[44px] w-full appearance-none px-3 py-2 pr-10 border border-white/40 rounded-xl text-base sm:text-sm bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                >
                  {eventFilters.map((item) => (
                    <option key={item.value} value={item.value}>{item.label}</option>
                  ))}
                </select>
                <svg className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </div>

              <div className="relative flex-1 min-w-[150px]">
                <label htmlFor="header-date-range" className="sr-only">Select date range</label>
                <select
                aria-label="Select date range"
                  id="header-date-range"
                  value={controlledRange ?? selectedRange}
                  className="min-h-[44px] w-full appearance-none px-3 py-2 pr-10 border border-white/40 rounded-xl text-base sm:text-sm bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                  onChange={handleDateRangeChange}
                >
                  {DATE_RANGES.map((item) => (
                    <option key={item.value} value={item.value}>{item.label}</option>
                  ))}
                </select>
                <svg className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </div>
            </div>
              </>
            )}
          </div>
        </div>
      </header>
    </ErrorBoundary>
  );
};

export default DashboardHeader;
