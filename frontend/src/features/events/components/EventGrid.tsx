import React from 'react';
import EventCard from './EventCard';
import { EventCardSkeleton } from './ContentSkeletons';
import type { Event } from '../types/shared';
export interface EventGridProps {
  events: Event[]; isLoading?: boolean; hasMore?: boolean; onLoadMore?: () => void;
  onEventClick?: (event: Event) => void; error?: string | null; onRetry?: () => void;
  emptyMessage?: string; emptyTitle?: string; emptyDescription?: string; emptyAction?: React.ReactNode; favoriteIds?: Set<number> | null; onFavoriteToggle?: (eventId: number) => void;
  onWishlistAuthRequired?: (event: Event) => void;
}
const gridClass = 'grid min-w-0 grid-cols-1 gap-4 sm:gap-6 md:grid-cols-2 xl:grid-cols-3';
const EventGrid = ({ events, isLoading = false, hasMore = false, onLoadMore, onEventClick, error = null, onRetry, emptyMessage = 'No events found.', emptyTitle, emptyDescription, emptyAction, favoriteIds, onFavoriteToggle, onWishlistAuthRequired }: EventGridProps) => {
  if (isLoading) return (
    <div className={gridClass} aria-busy="true" role="status" aria-label="Loading events">
      {Array.from({ length: 6 }).map((_, i) => <EventCardSkeleton key={i} />)}
    </div>
  );
  if (error) return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-600">
      <p>{error}</p>
      {onRetry && <button type="button" onClick={onRetry} className="mt-3 inline-flex min-h-[44px] items-center rounded-xl border border-red-300 px-4 py-2 font-semibold">Retry</button>}
    </div>
  );
  if (!events?.length) return (
    <div className="min-w-0 rounded-3xl border border-slate-200 bg-white px-5 py-10 text-center shadow-sm sm:p-10">
      <div aria-hidden="true" className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-indigo-600 via-violet-600 to-rose-500 text-4xl shadow-lg shadow-indigo-200">
        <svg aria-hidden="true" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg>
      </div>
      <p className="mb-2 break-words text-xl font-bold text-slate-900">{emptyTitle ?? emptyMessage}</p>
      <p className="mx-auto max-w-md break-words text-sm text-slate-500">{emptyDescription ?? 'Try adjusting your search or filters.'}</p>
      {emptyAction && <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{emptyAction}</div>}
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
          <button type="button" onClick={onLoadMore} className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 px-5 py-2 text-sm font-semibold hover:border-indigo-400">Load More</button>
        </div>
      )}
    </>
  );
};
export default React.memo(EventGrid);
