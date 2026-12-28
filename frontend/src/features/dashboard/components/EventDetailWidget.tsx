import React, { useEffect, useState } from 'react';
/* global process */
import { useParams } from 'react-router-dom';
import { useEventDetail } from '../hooks/useEvents';
import { ErrorBoundary } from './ErrorBoundary';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { track } from '@/lib/analytics';

interface TierRow {
  tier: string;
  sold: number;
  capacity: number;
  price: number;
  revenue?: number;
  conversionRate?: number;
}

interface PricingPoint {
  label: string;
  price: number;
  date?: string;
  status?: 'active' | 'upcoming' | 'past';
}

const getStatusLabel = (status?: string) => {
  const normalized = (status || 'unknown').toLowerCase();
  if (normalized === 'draft') return 'Draft';
  if (normalized === 'pending_review' || normalized === 'pending') return 'Pending admin review';
  if (normalized === 'live' || normalized === 'published' || normalized === 'active') return 'Published';
  if (normalized === 'past' || normalized === 'completed' || normalized === 'archived') return 'Completed';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'Cancelled';
  if (normalized === 'flagged') return 'Flagged';
  if (normalized === 'unknown') return 'Unknown status';
  return normalized.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
};

const getStatusBadgeClasses = (status?: string) => {
  const normalized = (status || 'unknown').toLowerCase();
  if (normalized === 'draft') return 'bg-slate-100 text-slate-700 border-slate-200';
  if (normalized === 'pending_review' || normalized === 'pending' || normalized === 'flagged') return 'bg-amber-100 text-amber-700 border-amber-200';
  if (normalized === 'live' || normalized === 'published' || normalized === 'active') return 'bg-emerald-100 text-emerald-700 border-emerald-200';
  if (normalized === 'past' || normalized === 'completed' || normalized === 'archived') return 'bg-blue-100 text-blue-700 border-blue-200';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'bg-rose-100 text-rose-700 border-rose-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
};

/** Improved error boundary fallback with retry and dismiss actions */
const ErrorFallback = ({
  reset,
  onDismiss,
}: {
  error: Error;
  reset: () => void;
  onDismiss: () => void;
}) => (
  <div className="bg-white rounded-lg border border-rose-200 p-4" role="alert">
    <div className="flex items-start gap-3">
      <svg
        className="w-5 h-5 text-rose-500 flex-shrink-0 mt-0.5"
        fill="currentColor"
        viewBox="0 0 20 20"
        aria-hidden="true"
      >
        <path
          fillRule="evenodd"
          d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
          clipRule="evenodd"
        />
      </svg>
      <div>
        <h3 className="text-base font-semibold text-rose-800">Unable to load event details</h3>
        <p className="text-sm text-rose-600 mt-1">Please try again in a moment.</p>
        <div className="mt-3 flex gap-2">
          <button
            onClick={reset}
            className="flex-1 py-1.5 rounded-md text-sm font-medium text-rose-700 bg-rose-100 border border-rose-200 hover:bg-rose-200 transition-colors"
            aria-label="Retry loading event details"
          >
            Try Again
          </button>
          <button
            onClick={onDismiss}
            className="flex-1 py-1.5 rounded-md text-sm font-medium text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 transition-colors"
            aria-label="Close"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  </div>
);;

const formatCurrency = (value: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number.isFinite(value) ? value : 0);

const formatDate = (value?: string) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
};

const SkeletonInfoCard = () => (
  <div className="bg-slate-50 rounded-lg p-4 border border-slate-100 animate-pulse">
    <div className="h-4 w-1/3 bg-slate-200 rounded mb-3" />
    <div className="space-y-2">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="h-4 w-full bg-slate-200 rounded" />
      ))}
    </div>
  </div>
);

const SkeletonTierCard = () => (
  <div className="bg-slate-50 rounded-lg p-4 border border-slate-100 animate-pulse">
    <div className="h-4 w-1/3 bg-slate-200 rounded mb-3" />
    <div className="space-y-3">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="flex items-center justify-between">
          <div className="h-4 w-1/3 bg-slate-200 rounded" />
          <div className="flex items-center gap-2">
            <div className="h-4 w-16 bg-slate-200 rounded" />
            <div className="h-4 w-12 bg-slate-200 rounded" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

const SkeletonPricingCard = () => (
  <div className="bg-slate-50 rounded-lg p-4 border border-slate-100 animate-pulse">
    <div className="h-4 w-1/3 bg-slate-200 rounded mb-3" />
    <div className="space-y-2">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="flex justify-between">
          <div className="h-3 w-1/4 bg-slate-200 rounded" />
          <div className="h-4 w-20 bg-slate-200 rounded" />
        </div>
      ))}
    </div>
  </div>
);

const EmptyBlock = ({ children }: { children: React.ReactNode }) => (
  <p className="text-xs text-slate-400 italic">{children}</p>
);

const EmptyEventState = () => (
  <div role="status" className="bg-white rounded-lg border border-slate-200 p-4">
    <h3 className="text-sm font-semibold text-slate-700 mb-1">Event Details</h3>
    <p className="text-sm text-slate-500">
      This event is no longer available. It may have been deleted, archived, or you may not have access to it.
    </p>
  </div>
);

const EventDetailWidgetContent = ({
  eventId,
  onViewAnalytics,
  onManageInventory,
  onEditEvent,
}: {
  eventId: string | number;
  onViewAnalytics?: () => void;
  onManageInventory?: () => void;
  onEditEvent?: () => void;
}) => {
  const { data: event, isLoading, isError, refetch } = useEventDetail(eventId, true) as ReturnType<typeof useEventDetail> & { refetch?: () => void };
  const [dismissed, setDismissed] = useState(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (isError || (!isLoading && !event)) {
      track('dashboard_event_detail_unavailable', { event_id: String(eventId) });
    }
  }, [event, eventId, isError, isLoading]);

  if (isLoading) {
    return (
      <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5" aria-busy="true">
        <div className={reducedMotion ? '' : 'animate-pulse'}>
          <div className="h-5 w-40 bg-slate-200 rounded mb-4" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 mb-4">
            <SkeletonInfoCard />
            <SkeletonTierCard />
            <SkeletonPricingCard />
          </div>
        </div>
      </div>
    );
  }

  if (isError) {
    if (dismissed) return null;
    return (
      <div role="alert" className="bg-white rounded-lg border border-rose-200 p-4">
        <h3 className="text-base font-semibold text-rose-800">Unable to load event details</h3>
        <p className="text-sm text-rose-600 mt-1">Please try again in a moment.</p>
        <div className="mt-3 flex gap-2">
          {refetch && (
            <button type="button" onClick={() => refetch()} className="px-3 py-1.5 rounded-md text-sm font-medium text-rose-700 bg-rose-100 border border-rose-200">
              Retry
            </button>
          )}
          <button type="button" onClick={() => setDismissed(true)} className="px-3 py-1.5 rounded-md text-sm font-medium text-slate-600 bg-slate-50 border border-slate-200">
            Close
          </button>
        </div>
      </div>
    );
  }
  if (!event) {
    return <EmptyEventState />;
  }

  const tierData: TierRow[] = Array.isArray(event.tiers) && event.tiers.length
    ? event.tiers.map((tier) => {
        const sold = Number(tier.sold ?? 0);
        const capacity = Number(tier.capacity ?? 0);
        const revenue = Number(tier.price ?? 0) * sold;
        const conversionRate = capacity > 0 ? Math.min(100, Math.max(0, Math.round((sold / capacity) * 100))) : 0;

        return {
          ...tier,
          sold,
          capacity,
          revenue,
          conversionRate,
        };
      })
    : [];

  const pricingTimeline: PricingPoint[] = Array.isArray(event.pricing_timeline)
    ? event.pricing_timeline.map((point, index) => {
        const now = Date.now();
        const start = point.date ? new Date(point.date).getTime() : NaN;
        const end = (point as any).endDate
          ? new Date((point as any).endDate).getTime() : NaN;
        // Step 198: a window is active for its whole span, not only
        // at its start instant. Trust the server flag, fall back to
        // the start/end span.
        const status: PricingPoint['status'] =
          (point as any).isActive === true
            || (Number.isFinite(start) && Number.isFinite(end) && start <= now && now <= end)
            ? 'active'
            : Number.isFinite(start) && start > now
              ? 'upcoming'
              : 'past';

        return {
          ...point,
          status,
          label: point.label || `Window ${index + 1}`,
        };
      })
    : [];

  return (
    <div className="bg-white rounded-lg border border-slate-200 p-4 sm:p-5">
      <h3 className="text-base font-bold text-slate-800 mb-3">Event Details</h3>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="bg-slate-50 rounded-lg p-4 border border-slate-100">
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Event Information</h4>
          <dl className="space-y-2 text-sm text-slate-700">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Event ID</dt>
              <dd className="font-medium text-right truncate">{event.id}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Status</dt>
              <dd className="font-medium text-right">
                <span className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-semibold ${getStatusBadgeClasses(event.status)}`}>
                  {getStatusLabel(event.status)}
                </span>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Venue</dt>
              <dd className="font-medium text-right truncate" title={event.venueName || event.venue_name || ''}>
                {event.venueName || event.venue_name || '—'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Date</dt>
              <dd className="font-medium text-right">{event.startDate || event.start_date || '—'}</dd>
            </div>
          </dl>
        </div>

        <div className="bg-slate-50 rounded-lg p-4 border border-slate-100">
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Tier Breakdown</h4>
          {tierData.length === 0 ? (
            event.tiers === undefined ? (
              <EmptyBlock>Tier data unavailable</EmptyBlock>
            ) : (
              <EmptyBlock>No ticket tiers have been created for this event yet.</EmptyBlock>
            )
          ) : (
            <ul className="space-y-3 text-sm text-slate-700">
              {tierData.map((tier, i) => {
                const capacity = Math.max(1, tier.capacity || 1);
                const pct = Math.min(100, Math.max(0, Math.round((tier.sold / capacity) * 100)));
                const revenue = Number(tier.revenue ?? 0);
                const conversionRate = tier.conversionRate ?? pct;

                return (
                  <li key={`${tier.tier}-${i}`} className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate max-w-[12rem]" title={tier.tier}>{tier.tier}</span>
                      <span className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-xs text-slate-500">{tier.sold}/{tier.capacity || 0}</span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-indigo-100 text-indigo-700">
                          {pct}%
                        </span>
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div className="h-full rounded-full bg-indigo-600" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex justify-between gap-2 text-[11px] text-slate-500">
                      <span title="Current tier price × tickets sold; excludes pricing-window prices and refunds">
                        ≈ {formatCurrency(revenue)} gross
                      </span>
                      <span>{conversionRate}% sold through</span>
                    </div>
                    {tier.capacity > 0 && tier.capacity - tier.sold <= Math.max(5, tier.capacity * 0.1) && (
                      <p role="alert" className="text-[11px] font-semibold text-rose-600">
                        Low stock: {Math.max(0, tier.capacity - tier.sold)} remaining
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="bg-slate-50 rounded-lg p-4 border border-slate-100 sm:col-span-2 lg:col-span-1">
          <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Pricing Timeline</h4>
          {pricingTimeline.length === 0 ? (
            event.pricing_timeline === undefined ? (
              <EmptyBlock>No pricing windows configured</EmptyBlock>
            ) : (
              <EmptyBlock>No scheduled price changes for this event.</EmptyBlock>
            )
          ) : (
            <ul className="space-y-2 text-xs text-slate-600">
              {pricingTimeline.map((point, i) => {
                const styles =
                  point.status === 'active'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : point.status === 'upcoming'
                      ? 'bg-blue-50 text-blue-700 border-blue-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200';

                return (
                  <li key={`${point.label}-${i}`} className={`flex items-center justify-between gap-3 border rounded-lg p-2 ${styles}`}>
                    <div className="min-w-0">
                      <span className="block font-semibold truncate">{point.label}</span>
                      <span className="block text-[10px] opacity-80">
                        {point.date ? formatDate(point.date) : 'Date TBD'}
                        {point.status === 'upcoming' && point.date
                          ? ` · in ${Math.max(1, Math.ceil((new Date(point.date).getTime() - Date.now()) / 86400000))}d`
                          : point.status === 'active' ? ' · active now' : ''}
                      </span>
                    </div>
                    <span className="font-semibold text-slate-800 flex-shrink-0">{formatCurrency(point.price)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="mt-4 pt-4 border-t border-slate-100 flex flex-wrap gap-2">
        <button
          onClick={() => onViewAnalytics?.()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 hover:border-slate-300 transition-colors"
          aria-label="View full analytics"
        >
          View Analytics
        </button>
        <button
          onClick={() => onManageInventory?.()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 hover:border-slate-300 transition-colors"
          aria-label="Manage inventory"
        >
          Manage Inventory
        </button>
        <button
          onClick={() => onEditEvent?.()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 transition-colors"
          aria-label="Edit event"
        >
          Edit Event
        </button>
      </div>
    </div>
  );
};

const EventDetailWidget = ({
  eventId,
  onViewAnalytics,
  onManageInventory,
  onEditEvent,
}: {
  eventId?: string | number;
  onViewAnalytics?: () => void;
  onManageInventory?: () => void;
  onEditEvent?: () => void;
}) => {
  const { eventId: routeEventId } = useParams();

  const resolvedEventId = eventId ?? routeEventId;

  if ((process as any).env.NODE_ENV !== 'production' && eventId && routeEventId && String(eventId) !== String(routeEventId)) {
    console.warn(
      `[EventDetailWidget] Conflicting event IDs: prop=${eventId}, URL param=${routeEventId}. Using prop value.`
    );
  }

  if (!resolvedEventId) {
    return (
      <p className="text-sm text-slate-500">
        No event selected — expand an event card from the dashboard to view details.
      </p>
    );
  }

  return (
    <ErrorBoundary
      fallbackRender={(error, reset) => (
        <ErrorFallback
          error={error}
          reset={reset}
          onDismiss={reset}
        />
      )}
    >
      <EventDetailWidgetContent
        eventId={resolvedEventId}
        onViewAnalytics={onViewAnalytics}
        onManageInventory={onManageInventory}
        onEditEvent={onEditEvent}
      />
    </ErrorBoundary>
  );
};

export default EventDetailWidget;
