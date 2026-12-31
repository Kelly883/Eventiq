import React from 'react';
const formatMoney=(amount:number,currency:string)=>{const value=Number.isFinite(amount)?amount:0;try{return new Intl.NumberFormat(undefined,{style:'currency',currency:currency.toUpperCase(),minimumFractionDigits:2,maximumFractionDigits:2}).format(value);}catch{return `${currency} ${value.toFixed(2)}`;}};

export interface SummaryCardsProps {
  totalTickets?: number; upcomingTickets?: number; upcomingEventsCount?: number;
  /** @deprecated past-events card replaced by Upcoming Tickets in the dashboard upgrade; kept for caller compatibility. */
  pastEventsCount?: number;
  totalSpent?: number; currency?: string; totalSpentLabel?: string;
  trends?: Partial<Record<'totalTickets'|'upcomingTickets'|'upcomingEventsCount'|'pastEventsCount'|'totalSpent', string>>;
  loading?: boolean; error?: string | null; onRetry?: () => void;
}
/** Attendee metrics: Total / Upcoming Tickets / Upcoming Events / Total Spent.
 *  2-column on mobile, 4-across on desktop; values wrap, never overflow. */
export const SummaryCards: React.FC<SummaryCardsProps> = ({ totalTickets=0, upcomingTickets=0, upcomingEventsCount=0, totalSpent=0, currency='NGN', totalSpentLabel, trends, loading=false, error=null, onRetry }) => {
  if (error) return (<section aria-label="Ticket summary"><div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 font-semibold underline">Retry</button>}</div></section>);
  const cards=[
    {key:'totalTickets',label:'Total Tickets',value:String(totalTickets),accent:'bg-indigo-600'},
    {key:'upcomingTickets',label:'Upcoming Tickets',value:String(upcomingTickets),accent:'bg-rose-500'},
    {key:'upcomingEventsCount',label:'Upcoming Events',value:String(upcomingEventsCount),accent:'bg-violet-500'},
    {key:'totalSpent',label:'Total Spent',value:totalSpentLabel ?? formatMoney(totalSpent,currency),accent:'bg-emerald-500'},
  ] as const;
  return (<section aria-label="Ticket summary" aria-busy={loading} className="min-w-0">
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      {cards.map(c=> loading
        ? <div key={c.key} role="status" aria-label={`Loading ${c.label}`} className="h-24 animate-pulse sm:h-28 rounded-2xl bg-slate-100" />
        : <article key={c.key} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm sm:p-5">
            <span aria-hidden="true" className={`mb-2 block h-1.5 w-8 sm:mb-3 rounded-full ${c.accent}`} />
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 sm:text-sm sm:normal-case sm:tracking-normal">{c.label}</p>
            <p className="stat-value mt-0.5 break-words text-xl sm:mt-1 sm:text-3xl font-bold text-slate-900">{c.value}</p>
            {trends?.[c.key] && <p className="mt-1 text-xs text-slate-500">{trends[c.key]}</p>}
          </article>)}
    </div></section>);
};
export default SummaryCards;
