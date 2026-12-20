import React from 'react';
const formatMoney=(amount:number,currency:string)=>{try{return new Intl.NumberFormat(undefined,{style:'currency',currency:currency.toUpperCase()}).format(amount);}catch{return `${currency} ${amount.toFixed(2)}`;}};

export interface SummaryCardsProps {
  totalTickets?: number; upcomingEventsCount?: number; pastEventsCount?: number;
  totalSpent?: number; currency?: string;
  trends?: Partial<Record<'totalTickets'|'upcomingEventsCount'|'pastEventsCount'|'totalSpent', string>>;
  loading?: boolean; error?: string | null; onRetry?: () => void;
}
/** PRD 176: four attendee metrics, 2x2 on desktop, stacked on mobile. */
export const SummaryCards: React.FC<SummaryCardsProps> = ({ totalTickets=0, upcomingEventsCount=0, pastEventsCount=0, totalSpent=0, currency='NGN', trends, loading=false, error=null, onRetry }) => {
  if (error) return (<section aria-label="Ticket summary"><div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 font-semibold underline">Retry</button>}</div></section>);
  const cards=[
    {key:'totalTickets',label:'Total Tickets',value:String(totalTickets)},
    {key:'upcomingEventsCount',label:'Upcoming Events',value:String(upcomingEventsCount)},
    {key:'pastEventsCount',label:'Past Events',value:String(pastEventsCount)},
    {key:'totalSpent',label:'Total Spent',value:formatMoney(totalSpent,currency)},
  ] as const;
  return (<section aria-label="Ticket summary" aria-busy={loading}>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {cards.map(c=> loading
        ? <div key={c.key} role="status" aria-label={`Loading ${c.label}`} className="h-28 animate-pulse rounded-xl bg-slate-100" />
        : <article key={c.key} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm font-medium text-slate-500">{c.label}</p>
            <p className="stat-value mt-2 break-words text-3xl font-bold text-slate-900">{c.value}</p>
            {trends?.[c.key] && <p className="mt-1 text-xs text-slate-500">{trends[c.key]}</p>}
          </article>)}
    </div></section>);
};
export default SummaryCards;
