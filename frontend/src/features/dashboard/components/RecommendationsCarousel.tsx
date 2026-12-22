import React, { useRef } from 'react';
import { Link } from 'react-router-dom';
export interface RecommendedEvent { id: string|number; title: string; startDatetime?: string|null; image?: string|null; venue?: string|null; }
export interface RecommendationsCarouselProps { events?: RecommendedEvent[]; loading?: boolean; error?: string|null; onRetry?: () => void; }
/** PRD 176: horizontally scrollable recommended (real upcoming public) events. */
export const RecommendationsCarousel: React.FC<RecommendationsCarouselProps> = ({ events=[], loading=false, error=null, onRetry }) => {
  const track=useRef<HTMLUListElement>(null);
  const scroll=(dir:number)=>track.current?.scrollBy({left:dir*320,behavior:'smooth'});
  return (<section aria-label="Recommended events" aria-busy={loading} className="dashboard-section">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="section-heading">Recommended Events</h2>
    {events.length>1 && <div className="flex gap-2"><button type="button" aria-label="Scroll recommendations left" onClick={()=>scroll(-1)} className="min-h-[44px] min-w-[44px] rounded-lg border border-slate-200 bg-white">←</button><button type="button" aria-label="Scroll recommendations right" onClick={()=>scroll(1)} className="min-h-[44px] min-w-[44px] rounded-lg border border-slate-200 bg-white">→</button></div>}</div>
    {loading ? <div className="flex gap-4 overflow-hidden">{[1,2,3].map(i=><div key={i} role="status" aria-label="Loading recommendations" className="h-56 w-[min(16rem,calc(100vw-4rem))] shrink-0 animate-pulse rounded-xl bg-slate-100" />)}</div>
    : error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 font-semibold underline">Retry</button>}</div>
    : events.length===0 ? <div className="empty-state empty-state-sm"><h3 className="empty-state-title">No recommendations yet</h3><p className="empty-state-text">New upcoming events will appear here.</p><Link to="/events" className="btn-primary">Browse Events</Link></div>
    : <ul ref={track} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Recommended event list">{events.map(ev=>(
        <li key={ev.id} className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {ev.image ? <img src={ev.image} alt="" className="h-40 w-full object-cover" loading="lazy" /> : <div aria-hidden="true" className="h-40 w-full bg-gradient-to-r from-indigo-100 to-rose-100" />}
          <div className="space-y-2 p-4"><h3 className="break-words font-semibold text-slate-900" title={ev.title}>{ev.title}</h3>
          <p className="break-words text-sm text-slate-500">{ev.startDatetime ? new Date(ev.startDatetime).toLocaleString() : 'Date TBA'}{ev.venue ? ` · ${ev.venue}` : ''}</p>
          <Link to={`/events/${ev.id}`} className="btn-secondary event-card-cta">View Event</Link></div></li>))}</ul>}
  </section>);
};
export default RecommendationsCarousel;
