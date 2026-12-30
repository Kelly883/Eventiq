import React from 'react';
import { Link } from 'react-router-dom';
import { DeliveryStatusBadge } from '../../delivery/components/DeliveryStatusBadge';
import { formatUserDate } from '../../../lib/userPreferences';

export interface ActivityItem { id: string|number; eventTitle: string; tierName?: string|null; purchasedAt?: string|null; deliveryStatus?: string|null; status?: string|null; reference?: string|number|null; }
export interface ActivityFeedProps { items?: ActivityItem[]; totalCount?: number; loading?: boolean; error?: string|null; onRetry?: () => void; onSelect?: (item: ActivityItem) => void; }
/** PRD 176: recent purchases; each row links to the real ticket detail. */
export const ActivityFeed: React.FC<ActivityFeedProps> = ({ items=[], totalCount, loading=false, error=null, onRetry, onSelect }) => (
  <section aria-label="Recent ticket purchases" aria-busy={loading} className="dashboard-section">
    <h2 className="section-heading">Recent Purchases</h2>
    {loading ? <div className="space-y-3">{[1,2,3].map(i=><div key={i} role="status" aria-label="Loading recent purchases" className="h-16 animate-pulse rounded-xl bg-slate-100" />)}</div>
    : error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 font-semibold underline">Retry</button>}</div>
    : items.length===0 ? <div className="empty-state empty-state-sm"><h3 className="empty-state-title">No tickets yet</h3><p className="empty-state-text">Your purchased tickets will appear here once you book an event.</p><Link to="/events" className="btn-primary">Browse Events</Link></div>
    : <><ul className="max-h-96 space-y-3 overflow-y-auto pr-1">{items.map(item=>(
        <li key={item.id}><Link to={`/my-tickets/${item.id}`} onClick={()=>onSelect?.(item)} className="flex min-h-[44px] flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm hover:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-500">
          <span className="min-w-0 flex-1"><span className="block truncate font-semibold text-slate-900">{item.eventTitle}</span>
          <span className="block text-sm text-slate-500">{[item.tierName, item.purchasedAt ? formatUserDate(item.purchasedAt) : null, item.reference ? `#${item.reference}` : null].filter(Boolean).join(' · ')}</span></span>
          {item.deliveryStatus ? <DeliveryStatusBadge status={item.deliveryStatus} size="sm" label={`Delivery: ${String(item.deliveryStatus).replace(/_/g,' ')}`} /> : item.status ? <span className="text-xs font-medium capitalize text-slate-600">{String(item.status).replace(/_/g,' ')}</span> : null}
        </Link></li>))}</ul>
      {typeof totalCount === 'number' && totalCount > items.length && <p className="mt-2 text-sm text-slate-500">Showing {items.length} most recent of {totalCount} tickets.</p>}
      <Link to="/my-tickets" className="btn-text view-all-btn">View All Tickets</Link></>}
  </section>);
export default ActivityFeed;
