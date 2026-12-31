import React from 'react';
import { Link } from 'react-router-dom';
import { formatUserDate } from '../../../lib/userPreferences';
import { eventPath } from '../../events/utils/eventUrl';
export interface RecommendedEvent { id: string|number; title: string; slug?: string|null; startDatetime?: string|null; endDatetime?: string|null; isHappeningNow?: boolean; image?: string|null; venue?: string|null; timezone?: string|null; }
export interface RecommendationsCarouselProps { events?: RecommendedEvent[]; loading?: boolean; error?: string|null; onRetry?: () => void; }
/** PRD 176: recommended (real upcoming public) events, grid layout. */
export const RecommendationsCarousel: React.FC<RecommendationsCarouselProps> = ({ events=[], loading=false, error=null, onRetry }) => {
  return (<section aria-label="Recommended events" aria-busy={loading} className="dashboard-section">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="section-heading">Recommended Events</h2>
</div>
    {loading ? <div className="flex gap-4 overflow-hidden">{[1,2,3].map(i=><div key={i} role="status" aria-label="Loading recommendations" className="h-56 w-[min(16rem,calc(100vw-4rem))] shrink-0 animate-pulse rounded-xl bg-slate-100" />)}</div>
    : error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 font-semibold underline">Retry</button>}</div>
    : events.length===0 ? <div className="empty-state empty-state-sm"><h3 className="empty-state-title">No recommendations yet</h3><p className="empty-state-text">New upcoming events will appear here.</p><Link to="/events" className="btn-primary">Browse Events</Link></div>
    : <ul className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Recommended event list">{events.map(ev=>(
        <li key={ev.id} className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {ev.image ? <img src={ev.image} alt="" className="h-40 w-full object-cover" loading="lazy" /> : <div aria-hidden="true" className="h-40 w-full bg-gradient-to-r from-indigo-100 to-rose-100" />}
          <div className="space-y-2 p-4"><h3 className="break-words font-semibold text-slate-900" title={ev.title}>{ev.title}</h3>
          {ev.isHappeningNow && <span className="inline-flex w-fit items-center rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white">Happening now</span>}
          <p className="break-words text-sm text-slate-500">{ev.startDatetime && !Number.isNaN(new Date(ev.startDatetime).getTime()) ? formatUserDate(ev.startDatetime, { withTime: true, timeZone: ev.timezone }) : 'Date TBA'}{ev.venue ? ` · ${ev.venue}` : ''}</p>
          <Link to={eventPath(ev)} className="btn-secondary event-card-cta" aria-label={`View event: ${ev.title}`}>View Event</Link></div></li>))}</ul>}
  </section>);
};
export default RecommendationsCarousel;
