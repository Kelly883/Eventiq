import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import toast from 'react-hot-toast';
import { showToast, showToastWithAction } from '../../../lib/api';
import { formatDistanceToNow } from 'date-fns';
import { List } from 'react-window';
import { useSalesActivity, useSalesActivitySSE, SalesActivityItem } from '../hooks/useDashboardMetrics';
import { ErrorBoundary } from './ErrorBoundary';
import { useSearchParams } from 'react-router-dom';
import { useNavigate } from 'react-router-dom';
import { useReducedMotion } from '../hooks/useReducedMotion';

interface ActivityFilters {
  event?: string;
  tier?: string;
  dateFrom?: string;
  dateTo?: string;
}

const FILTER_KEYS: Array<keyof ActivityFilters> = ['event', 'tier', 'dateFrom', 'dateTo'];

const SkeletonRow = ({ reducedMotion }: { reducedMotion: boolean }) => (
  <li className="py-3 border-b border-slate-100" aria-hidden="true">
    <div className={`flex items-start gap-3 ${reducedMotion ? '' : 'animate-pulse'}`}>
      <div className="w-8 h-8 rounded-md bg-slate-200 flex-shrink-0" />
      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="h-4 w-3/4 bg-slate-200 rounded" />
        <div className="h-3 w-1/3 bg-slate-200 rounded" />
      </div>
      <div className="hidden sm:block w-16 h-4 bg-slate-200 rounded" />
      <div className="hidden sm:block w-20 h-4 bg-slate-200 rounded" />
      <div className="hidden sm:block w-16 h-4 bg-slate-200 rounded" />
    </div>
  </li>
);

const EmptyState = ({ hasFilters, onClearFilters }: { hasFilters: boolean; onClearFilters: () => void }) => (
  <li role="status" className="text-center py-10 text-slate-500">
    <svg className="w-12 h-12 mx-auto text-slate-300 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
    <span className="block text-base font-semibold text-slate-700 mb-1">
      {hasFilters ? 'No matching activity' : 'No sales yet'}
    </span>
    <p className="text-sm">
      {hasFilters
        ? 'No sales match the selected filters.\nTry clearing filters or adjusting your criteria.'
        : 'New ticket sales will appear here in real time.\nThey\'ll show up instantly via SSE or within 30 seconds.'}
    </p>
    {hasFilters && (
      <button
        type="button"
        onClick={onClearFilters}
        className="mt-3 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
      >
        Clear all filters
      </button>
    )}
  </li>
);

const ErrorState = ({ onRetry }: { onRetry: () => void }) => (
  <li role="alert" className="py-8 text-center">
    <svg className="w-10 h-10 mx-auto text-rose-300 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
    </svg>
    <p className="text-base font-semibold text-slate-700 mb-1">Activity feed unavailable</p>
    <p className="text-sm text-slate-500 mb-3">We couldn&apos;t load recent sales right now.</p>
    <button
      type="button"
      onClick={onRetry}
      className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100"
    >
      Retry
    </button>
  </li>
);

/** Ticking relative timestamp, isolated so the whole feed doesn't re-render. */
const TimeAgo = ({ value, intervalMs = 30_000 }: { value: string; intervalMs?: number }) => {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return <time dateTime={value}>{value}</time>;
  }
  return (
    <time dateTime={parsed.toISOString()} title={parsed.toLocaleString()}>
      {formatDistanceToNow(parsed, { addSuffix: true })}
    </time>
  );
};

/** Seconds-since-refresh label; ticks alone at 1s so only this span re-renders. */
const RefreshedAgo = ({ at }: { at: Date }) => {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.floor((Date.now() - at.getTime()) / 1000));
  return <span>Updated {seconds}s ago</span>;
};

const dedupeById = (items: SalesActivityItem[]): SalesActivityItem[] =>
  items.filter((item, index, self) => index === self.findIndex((t) => String(t.id) === String(item.id)));


const ALL_COLUMNS = [
  { key: 'event' as const, label: 'Event' },
  { key: 'quantity' as const, label: 'Quantity' },
  { key: 'price' as const, label: 'Amount' },
  { key: 'time' as const, label: 'Time' },
];

export const SalesActivityFeed = ({
  currency = '₦',
  autoRefreshEnabled = true,
}: { currency?: string; autoRefreshEnabled?: boolean }) => {
  const displayCurrency = currency === 'NGN' ? '₦' : currency;
  // Each sale carries its own currency; only fall back to the feed-level
  // symbol for legacy rows without one.
  const formatAmount = (activity: SalesActivityItem): string => {
    const amount = Number(activity.price || 0);
    if (activity.currency) {
      try {
        return new Intl.NumberFormat('en-NG', {
          style: 'currency',
          currency: activity.currency,
          minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
          maximumFractionDigits: 2,
        }).format(amount);
      } catch {
        return `${activity.currency} ${amount.toLocaleString()}`;
      }
    }
    return `${displayCurrency}${amount.toLocaleString()}`;
  };
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [isExporting, setIsExporting] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [liveItems, setLiveItems] = useState<SalesActivityItem[]>([]);
  const [newActivityCount, setNewActivityCount] = useState(0);
  const knownActivityIds = useRef(new Set<string>());
  const hasLoadedActivities = useRef(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') {
      return { event: true, quantity: true, price: true, time: true };
    }
    try {
      const stored = localStorage.getItem('activity-feed-columns');
      if (stored) {
        return JSON.parse(stored);
      }
    } catch {
      // ignore parse errors
    }
    return { event: true, quantity: true, price: true, time: true };
  });
  const [showColumnMenu, setShowColumnMenu] = useState(false);
  // Step 198: clicking a row expands full transaction details.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const toggleExpanded = (id: string) =>
    setExpandedId((prev) => (prev === id ? null : id));
  const renderDetail = (activity: SalesActivityItem) => (
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-600 sm:grid-cols-3">
      <div><dt className="font-semibold text-slate-500">Event</dt><dd>{activity.eventName || 'Unknown Event'}</dd></div>
      <div><dt className="font-semibold text-slate-500">Tier</dt><dd>{activity.tier || 'All Tiers'}</dd></div>
      <div><dt className="font-semibold text-slate-500">Quantity</dt><dd>{activity.quantity}</dd></div>
      <div><dt className="font-semibold text-slate-500">Unit price</dt><dd>{formatAmount(activity)}</dd></div>
      <div>
        <dt className="font-semibold text-slate-500">Total</dt>
        <dd>{formatAmount({ ...activity, price: activity.totalAmount ?? activity.price * activity.quantity })}</dd>
      </div>
      <div>
        <dt className="font-semibold text-slate-500">Time</dt>
        <dd>{new Date(activity.timestamp).toLocaleString()}</dd>
      </div>
      {activity.buyerEmail && (
        <div><dt className="font-semibold text-slate-500">Buyer</dt><dd>{activity.buyerEmail}</dd></div>
      )}
      <div><dt className="font-semibold text-slate-500">Transaction</dt><dd>#{activity.id}</dd></div>
    </dl>
  );
  const filterEventRef = useRef<HTMLSelectElement>(null);
  const reducedMotion = useReducedMotion();

  const initialFilters = useMemo(
    (): ActivityFilters => ({
      event: searchParams.get('event') || '',
      tier: searchParams.get('tier') || '',
      dateFrom: searchParams.get('dateFrom') || '',
      dateTo: searchParams.get('dateTo') || '',
    }),
    [searchParams],
  );

  const [filters, setFilters] = useState<ActivityFilters>(initialFilters);
  const [optimisticFilters, setOptimisticFilters] = useState<ActivityFilters>(initialFilters);

  // Optimistic UI for filters - show filtered results instantly, sync URL after
  useEffect(() => {
    setOptimisticFilters(filters);
  }, [filters]);

  // Mirror filters into the URL without disturbing unrelated params (e.g. ?eventId=).
  const searchParamsRef = useRef(searchParams);
  searchParamsRef.current = searchParams;
  useEffect(() => {
    const prev = searchParamsRef.current;
    const changed = FILTER_KEYS.some((key) => (prev.get(key) || '') !== (filters[key] || ''));
    if (!changed) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const key of FILTER_KEYS) {
          const value = filters[key] || '';
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  }, [filters, setSearchParams]);

  // Keyboard shortcuts: Cmd+K for create event, / for filter focus
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+K or Ctrl+K
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        navigate('/organizer/events/create');
        return;
      }
      // / for filter focus (only if not typing in input/textarea)
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
          return;
        }
        e.preventDefault();
        filterEventRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [navigate]);

  const { data, isLoading, isFetching, error, refetch, dataUpdatedAt } = useSalesActivity(filters, autoRefreshEnabled);
  const toastedErrorRef = useRef<unknown>(null);
  // PRD 310: previous activities stay on screen; notify once per failure.
  // Auto-refresh failures are silent background noise.
  useEffect(() => {
    if (!error || autoRefreshEnabled || toastedErrorRef.current === error) return;
    toastedErrorRef.current = error;
    showToast?.('Failed to load activity feed', 'Showing the last loaded activity.', 'error');
  }, [error, autoRefreshEnabled]);
  const [sseError, setSSEError] = useState<{message?: string; consecutiveFailures?: number; totalFailures?: number} | null>(null);
  const activities = useMemo(() => data ?? [], [data]);

  useEffect(() => {
    const currentIds = new Set(activities.map((activity) => String(activity.id)));
    if (hasLoadedActivities.current) {
      const incomingCount = activities.filter((activity) => !knownActivityIds.current.has(String(activity.id))).length;
      if (incomingCount > 0) setNewActivityCount((count) => count + incomingCount);
    } else if (!isLoading) {
      hasLoadedActivities.current = true;
    }
    knownActivityIds.current = currentIds;
  }, [activities, isLoading]);

  const handleNewActivities = useCallback((incoming: SalesActivityItem[]) => {
    setLiveItems((prev) => dedupeById([...incoming, ...prev]).slice(0, 50));
    setLastRefresh(new Date());
  }, []);

  const handleSseError = useCallback(
    (sseFailure: { message: string; consecutiveFailures: number; totalFailures: number }) => {
      setSSEError(sseFailure);
    },
    [],
  );

  useSalesActivitySSE(handleNewActivities, handleSseError);

  // Stamp refresh time when a successful fetch settles. Keyed on the query's
  // `dataUpdatedAt` (a primitive) so this never loops on array identity.
  useEffect(() => {
    if (!isFetching && !error && dataUpdatedAt) setLastRefresh(new Date(dataUpdatedAt));
  }, [isFetching, error, dataUpdatedAt]);

  const baseActivities = useMemo(() => {
    const fetchedIds = new Set(activities.map((a) => String(a.id)));
    return dedupeById([...liveItems.filter((a) => !fetchedIds.has(String(a.id))), ...activities]);
  }, [activities, liveItems]);

  const eventOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of baseActivities) {
      if (a.eventId && !map.has(String(a.eventId))) map.set(String(a.eventId), a.eventName || 'Untitled event');
    }
    const options = [...map].map(([value, label]) => ({ value, label }));
    if (filters.event && !map.has(filters.event)) {
      options.unshift({ value: filters.event, label: filters.event });
    }
    return [{ value: '', label: 'All Events' }, ...options];
  }, [baseActivities, filters.event]);

  const tierOptions = useMemo(() => {
    // The option value is the tier id (what the API filters on) while the
    // label stays the human-readable tier name.
    const map = new Map<string, string>();
    for (const a of baseActivities) {
      const id = String(a.tierId ?? '');
      if (id && !map.has(id)) map.set(id, a.tier || 'Unnamed tier');
    }
    const options = [...map].map(([value, label]) => ({ value, label }));
    if (filters.tier && !map.has(filters.tier)) {
      options.unshift({ value: filters.tier, label: filters.tier });
    }
    return [{ value: '', label: 'All Tiers' }, ...options];
  }, [baseActivities, filters.tier]);

  const sortedActivities = useMemo(() => {
    const activeFilters = optimisticFilters;
    const from = activeFilters.dateFrom ? new Date(activeFilters.dateFrom) : null;
    const to = activeFilters.dateTo ? new Date(activeFilters.dateTo) : null;
    if (to && !Number.isNaN(to.getTime())) to.setHours(23, 59, 59, 999);

    return baseActivities
      .filter((a) => {
        if (activeFilters.event && String(a.eventId) !== activeFilters.event) return false;
        if (activeFilters.tier && String(a.tierId ?? '') !== activeFilters.tier) return false;
        const stamp = new Date(a.timestamp).getTime();
        if (from && !Number.isNaN(from.getTime()) && stamp < from.getTime()) return false;
        if (to && !Number.isNaN(to.getTime()) && stamp > to.getTime()) return false;
        return true;
      })
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [baseActivities, optimisticFilters]);

  const handleFilterChange = useCallback((newFilters: Partial<ActivityFilters>) => {
    setFilters((prev) => ({ ...prev, ...newFilters }));
  }, []);

  // Persist column visibility to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('activity-feed-columns', JSON.stringify(visibleColumns));
    } catch {
      // ignore quota errors
    }
  }, [visibleColumns]);

  const clearFilters = useCallback(() => {
    setFilters({ event: '', tier: '', dateFrom: '', dateTo: '' });
  }, []);

  const csvCell = (value: string | number | undefined | null): string => {
    let str = String(value === null || value === undefined ? '' : value);
    // Neutralize spreadsheet formula injection from buyer/event text.
    if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
    // If value contains comma, quote, or newline, wrap in quotes and escape existing quotes
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const exportToCSV = async () => {
    if (sortedActivities.length === 0) return;
    setIsExporting(true);
    try {
      const activitiesToExport = sortedActivities.slice(0, 1000);

      const headers = ['Event Name', 'Tier Name', 'Quantity', 'Unit Price', 'Total Amount', 'Sale Timestamp', 'Buyer Email'];
      const rows = activitiesToExport.map((a) => [
        a.eventName || '',
        a.tier || '',
        String(a.quantity),
        String(a.price),
        String(a.totalAmount ?? a.price * a.quantity),
        a.timestamp || '',
        a.buyerEmail || '',
      ]);
      const csv = [headers, ...rows]
        .map((row) => row.map(csvCell).join(','))
        .join('\r\n');

      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      // Improved filename with date, event, and tier info
      link.download = `activity-export-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      window.setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, 1000);
      toast.success('Activity exported successfully');
    } catch {
      showToastWithAction?.(
        'Failed to export activity',
        'Your activity could not be exported. Please try again.',
        'error',
        'Retry',
        () => { void exportToCSV(); },
      );
    } finally {
      setIsExporting(false);
    }
  };

  const hasActiveFilters = Boolean(filters.event || filters.tier || filters.dateFrom || filters.dateTo);

  const renderRows = () => {
    if (isLoading) {
      return Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={`skeleton-${i}`} reducedMotion={reducedMotion} />);
    }
    if (error && sortedActivities.length === 0) {
      return <ErrorState onRetry={() => refetch()} />;
    }
    if (sortedActivities.length === 0) {
      return <EmptyState hasFilters={hasActiveFilters} onClearFilters={clearFilters} />;
    }

    if (sortedActivities.length > 100) {
      const RowComponent = ({ index, style }: { index: number; style: React.CSSProperties }) => {
        const activity = sortedActivities[index];
        const expanded = expandedId === String(activity.id);
        return (
          <li style={style} className="py-2 px-0 border-b border-slate-100 last:border-0 overflow-hidden">
            <button type="button" aria-expanded={expanded}
              onClick={() => toggleExpanded(String(activity.id))}
              className="grid w-full grid-cols-[2rem_1fr] text-left sm:grid-cols-[2rem_1fr_5.5rem_6.5rem_7rem] items-start gap-x-3 gap-y-1.5">
              <span
                className="w-8 h-8 rounded-md flex items-center justify-center bg-indigo-100 text-indigo-700 text-xs font-bold flex-shrink-0"
                aria-hidden="true"
              >
                {activity.eventInitials || 'EV'}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-800 truncate" title={activity.eventName}>
                  {activity.eventName || 'Unknown Event'}
                </p>
                {visibleColumns.event && <p className="text-xs text-slate-500 truncate">{activity.tier || 'All Tiers'}</p>}
              </div>
              {visibleColumns.quantity && (
                <p className="hidden sm:block text-sm text-slate-700 text-right whitespace-nowrap">
                  {activity.quantity > 0 ? `${activity.quantity} ×` : '—'}
                </p>
              )}
              {visibleColumns.price && (
                <p className="hidden sm:block text-sm font-semibold text-slate-800 text-right whitespace-nowrap">
                  {formatAmount(activity)}
                </p>
              )}
              {visibleColumns.time && (
                <p className="hidden sm:block text-xs text-slate-400 text-right whitespace-nowrap">
                  <TimeAgo value={activity.timestamp} />
                </p>
              )}
              <p className="col-span-2 sm:hidden text-xs text-slate-500 flex flex-wrap gap-x-3">
                {visibleColumns.price && <span className="font-semibold text-slate-700">{formatAmount(activity)}</span>}
                {visibleColumns.quantity && <span>{activity.quantity > 0 ? `${activity.quantity} tickets` : 'No tickets'}</span>}
                {visibleColumns.time && (
                  <span className="text-slate-400">
                    <TimeAgo value={activity.timestamp} />
                  </span>
                )}
              </p>
            </button>
            {expanded && renderDetail(activity)}
          </li>
        );
      };
      return (
        <List
          rowComponent={({ index, style }: any) => <RowComponent index={index} style={style} />}
          rowCount={sortedActivities.length}
          rowHeight={(index: number) => (expandedId === String(sortedActivities[index]?.id) ? 190 : 72)}
          overscanCount={5}
          style={{ height: 432, width: '100%' }}
          rowProps={{}}
        />
      );
    }

    return sortedActivities.map((activity) => (
      <li
        key={activity.id}
        className="py-3 border-b border-slate-100 last:border-0 last:pb-0 first:pt-0 overflow-hidden"
      >
        <button type="button" aria-expanded={expandedId === String(activity.id)}
          onClick={() => toggleExpanded(String(activity.id))}
          className="grid w-full grid-cols-[2rem_1fr] text-left sm:grid-cols-[2rem_1fr_5.5rem_6.5rem_7rem] items-start gap-x-3 gap-y-1.5">
          <span
            className="w-8 h-8 rounded-md flex items-center justify-center bg-indigo-100 text-indigo-700 text-xs font-bold flex-shrink-0"
            aria-hidden="true"
          >
            {activity.eventInitials || 'EV'}
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-800 truncate" title={activity.eventName}>
              {activity.eventName || 'Unknown Event'}
            </p>
            {visibleColumns.event && <p className="text-xs text-slate-500 truncate">{activity.tier || 'All Tiers'}</p>}
          </div>
          {visibleColumns.quantity && (
            <p className="hidden sm:block text-sm text-slate-700 text-right whitespace-nowrap">
              {activity.quantity > 0 ? `${activity.quantity} ×` : '—'}
            </p>
          )}
          {visibleColumns.price && (
            <p className="hidden sm:block text-sm font-semibold text-slate-800 text-right whitespace-nowrap">
              {formatAmount(activity)}
            </p>
          )}
          {visibleColumns.time && (
            <p className="hidden sm:block text-xs text-slate-400 text-right whitespace-nowrap">
              <TimeAgo value={activity.timestamp} />
            </p>
          )}
          <p className="col-span-2 sm:hidden text-xs text-slate-500 flex flex-wrap gap-x-3">
            {visibleColumns.price && <span className="font-semibold text-slate-700">{formatAmount(activity)}</span>}
            {visibleColumns.quantity && <span>{activity.quantity > 0 ? `${activity.quantity} tickets` : 'No tickets'}</span>}
            {visibleColumns.time && (
              <span className="text-slate-400">
                <TimeAgo value={activity.timestamp} />
              </span>
            )}
          </p>
        </button>
        {expandedId === String(activity.id) && renderDetail(activity)}
      </li>
    ));
  };

  return (
    <ErrorBoundary
      fallbackRender={(error, reset) => (
        <div className="bg-white rounded-xl border border-rose-200 p-6" role="alert">
          <div className="flex items-start gap-3">
            <svg className="w-5 h-5 text-rose-500 flex-shrink-0 mt-0.5" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
            </svg>
            <div>
              <h3 className="text-lg font-semibold text-rose-800">Activity Feed Unavailable</h3>
              <p className="text-sm text-rose-600 mt-1">{error.message}</p>
              <button
                onClick={reset}
                className="mt-3 px-3 py-1.5 text-sm font-medium text-rose-700 bg-rose-100 border border-rose-200 rounded-lg hover:bg-rose-200"
              >
                Retry
              </button>
            </div>
          </div>
        </div>
      )}
    >
      <section className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden" aria-labelledby="activity-feed-title">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-800" id="activity-feed-title">
              Sales Activity Feed
              {import.meta.env.VITE_ACTIVITY_STREAM_URL && (
                <span className="bg-indigo-100 text-indigo-800 text-xs px-2 py-1 rounded ml-2">Live</span>
              )}
            </h2>
            {lastRefresh && (
              <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-1">
                <RefreshedAgo at={lastRefresh} />
                {isFetching && <span className="text-indigo-500" aria-hidden="true">⟳</span>}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowColumnMenu(!showColumnMenu)}
                className="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 border border-slate-200"
              >
                Columns
              </button>
              {showColumnMenu && (
                <div className="absolute right-0 mt-2 w-40 bg-white rounded-lg shadow-lg border border-slate-200 z-10">
                  {ALL_COLUMNS.map((col) => (
                    <label key={col.key} className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={visibleColumns[col.key]}
                        onChange={(e) => setVisibleColumns((prev) => ({ ...prev, [col.key]: e.target.checked }))}
                        className="rounded"
                      />
                      <span className="text-xs text-slate-700">{col.label}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={exportToCSV}
              disabled={isExporting || sortedActivities.length === 0}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors w-full sm:w-auto ${
                isExporting || sortedActivities.length === 0
                  ? 'opacity-50 cursor-not-allowed bg-slate-100 text-slate-400'
                  : 'text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200'
              }`}
              aria-label={isExporting ? 'Exporting activity…' : 'Export Activity to CSV'}
            >
              {isExporting ? 'Exporting…' : 'Export Activity'}
            </button>
          </div>
        </div>

        {newActivityCount > 0 && (
          <div className="px-4 py-2 bg-indigo-50 border-b border-indigo-100 flex items-center justify-between gap-3" role="status">
            <p className="text-xs font-medium text-indigo-800">
              {newActivityCount} new {newActivityCount === 1 ? 'sale' : 'sales'} received
            </p>
            <button
              type="button"
              onClick={() => setNewActivityCount(0)}
              className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded"
            >
              Mark as seen
            </button>
          </div>
        )}

        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label htmlFor="filter-event" className="block text-xs font-medium text-slate-600 mb-1">Event</label>
              <select
                aria-label="Filter by event"
                ref={filterEventRef}
                id="filter-event"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                value={filters.event}
                onChange={(e) => handleFilterChange({ event: e.target.value })}
              >
                {eventOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filter-tier" className="block text-xs font-medium text-slate-600 mb-1">Tier</label>
              <select
                aria-label="Filter by tier"
                id="filter-tier"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                value={filters.tier}
                onChange={(e) => handleFilterChange({ tier: e.target.value })}
              >
                {tierOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filter-date-from" className="block text-xs font-medium text-slate-600 mb-1">Date From</label>
              <input
                id="filter-date-from"
                type="date"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                value={filters.dateFrom}
                onChange={(e) => handleFilterChange({ dateFrom: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="filter-date-to" className="block text-xs font-medium text-slate-600 mb-1">Date To</label>
              <input
                id="filter-date-to"
                type="date"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                value={filters.dateTo}
                onChange={(e) => handleFilterChange({ dateTo: e.target.value })}
              />
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-500">Dates use your local calendar day, from 12:00 AM through 11:59 PM.</p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="mt-2 text-xs text-indigo-600 hover:text-indigo-800 font-semibold"
            >
              Clear all filters
            </button>
          )}
        </div>

        <div className="px-4 py-2 max-h-96 overflow-y-auto" aria-busy={isLoading || isFetching} style={{ maxHeight: '500px' }}>
        {isLoading ? (
          <SkeletonRow reducedMotion={reducedMotion} key="skeleton" />
        ) : sseError ? (
          <div role="alert" className="py-8 text-center bg-rose-50 border border-rose-200">
            <svg className="w-10 h-10 mx-auto text-rose-400 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
            <p className="text-base font-semibold text-rose-700 mb-1">SSE Stream Unavailable</p>
            <p className="text-sm text-rose-500 mb-3">{sseError?.message || 'Connection issue'}</p>
            {(sseError?.consecutiveFailures ?? 0) > 5 ? 'The real-time activity stream has encountered repeated issues.' : 'Connection unstable.'}
            <button
              type="button"
              onClick={() => setSSEError(null)}
              className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100">
              Retry
            </button>
          </div>
        ) : (
          <ul className="text-sm">{renderRows()}</ul>
        )}
      </div>
      </section>
    </ErrorBoundary>
  );
};

export default SalesActivityFeed;
