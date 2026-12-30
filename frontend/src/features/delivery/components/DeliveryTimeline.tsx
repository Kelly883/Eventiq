import React, { useState } from 'react';
import { DeliveryStatusBadge } from './DeliveryStatusBadge';

export interface DeliveryAttempt {
  id: string | number;
  timestamp?: string | Date | null;
  created_at?: string | null;
  status?: string | null;
  channel?: string | null;
  error?: string | null;
  error_message?: string | null;
  description?: string | null;
  recipient?: string | null;
}
interface DeliveryTimelineProps {
  deliveryHistory?: DeliveryAttempt[] | null;
  onItemToggle?: (attemptId: string | number) => void;
  loading?: boolean;
  emptyMessage?: string;
  className?: string;
}

const formatTimestamp = (value?: string | Date | null): string => {
  if (!value) return 'Time not reported';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};

/** Chronological delivery attempts; error details expand per item. */
export const DeliveryTimeline: React.FC<DeliveryTimelineProps> = ({
  deliveryHistory, onItemToggle, loading = false, emptyMessage = 'No delivery attempts recorded yet.', className = '',
}) => {
  const [expanded, setExpanded] = useState<Set<string | number>>(new Set());
  if (loading) {
    return (
      <div role="status" aria-label="Loading delivery timeline" className={`space-y-3 ${className}`}>
        {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />)}
      </div>
    );
  }
  const attempts = [...(deliveryHistory || [])].sort((a, b) => {
    const ta = new Date(a.timestamp ?? a.created_at ?? 0).getTime();
    const tb = new Date(b.timestamp ?? b.created_at ?? 0).getTime();
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
  });
  if (attempts.length === 0) return <p className={`text-sm text-slate-500 ${className}`}>{emptyMessage}</p>;

  const toggle = (id: string | number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    onItemToggle?.(id);
  };

  return (
    <ol className={`space-y-2 ${className}`} aria-label="Delivery attempts">
      {attempts.map((attempt, index) => {
        const error = attempt.error || attempt.error_message;
        const isOpen = expanded.has(attempt.id);
        return (
          <li key={attempt.id} className="border-b pb-3 last:border-0">
            <div className="flex flex-wrap items-center gap-3 py-1">
              <span aria-hidden="true" className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-700">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium capitalize text-slate-900">
                  {attempt.channel ? `${attempt.channel} delivery` : 'Delivery attempt'}
                </p>
                <p className="text-xs text-slate-500">
                  <time>{formatTimestamp(attempt.timestamp ?? attempt.created_at)}</time>
                  {attempt.recipient ? ` · ${attempt.recipient}` : ''}
                </p>
                {attempt.description && <p className="text-xs text-slate-500">{attempt.description}</p>}
              </div>
              <DeliveryStatusBadge status={attempt.status || 'unknown'} size="sm" />
              {error && (
                <button type="button" aria-expanded={isOpen} onClick={() => toggle(attempt.id)}
                  aria-label={`${isOpen ? 'Hide' : 'Show'} error details for attempt ${index + 1}`}
                  className="inline-flex min-h-[44px] items-center rounded border border-slate-300 px-3 py-1 text-xs font-medium hover:bg-slate-50">
                  {isOpen ? 'Hide error' : 'Error details'}
                </button>
              )}
            </div>
            {isOpen && error && (
              <div className="ml-11 mt-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
                <p className="mb-1 font-medium">Error</p>
                <p className="whitespace-pre-line break-words">{error}</p>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
};
export default DeliveryTimeline;
