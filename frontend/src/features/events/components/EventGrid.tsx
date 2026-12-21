import React from 'react';
import EventCard from './EventCard';
import { EventCardSkeleton } from './ContentSkeletons';
import type { Event } from '../types/shared';
export interface EventGridProps {
  events: Event[]; isLoading?: boolean; hasMore?: boolean; onLoadMore?: () => void;
  onEventClick?: (event: Event) => void; error?: string | null; onRetry?: () => void;
  emptyMessage?: string; favoriteIds?: Set<number> | null; onFavoriteToggle?: (eventId: number) => void;
  onWishlistAuthRequired?: (event: Event) => void;
}
const gridClass = 'grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3';
const EventGrid = ({ events, isLoading = false, hasMore = false, onLoadMore, onEventClick, error = null, onRetry, emptyMessage = 'No events found.', favoriteIds, onFavoriteToggle, onWishlistAuthRequired }: EventGridProps) => {
  if (isLoading) return (
    <div className={gridClass} aria-busy="true" role="status" aria-label="Loading events">
      {Array.from({ length: 6 }).map((_, i) => <EventCardSkeleton key={i} />)}
    </div>
  );
  if (error) return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-600">
      <p>{error}</p>
      {onRetry && <button type="button" onClick={onRetry} className="mt-3 rounded border border-red-300 px-3 py-1 font-medium">Retry</button>}
    </div>
  );
  if (!events?.length) return (
    <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-slate-500">
      <p className="mb-1 font-medium text-slate-700">{emptyMessage}</p>
      <p>Try adjusting your search or filters.</p>
    </div>
  );
  return (
    <>
      <div className={gridClass}>
        {events.map((event) => (
          <EventCard key={event.id} event={event} onClick={onEventClick}
            {...(favoriteIds ? { isFavorite: favoriteIds.has(Number(event.id)), onFavoriteToggle, onWishlistAuthRequired } : {})} />
        ))}
      </div>
      {hasMore && onLoadMore && (
        <div className="mt-8 text-center">
          <button type="button" onClick={onLoadMore} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium hover:border-indigo-400">Load More</button>
        </div>
      )}
    </>
  );
};
export default React.memo(EventGrid);
