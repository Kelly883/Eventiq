import React, { useId, useState } from 'react';
import { formatUserDate } from '../../../lib/userPreferences';
export interface EventSectionEvent { id?: string|number|null; title: string; date?: string|null; venue?: string|null; timezone?: string|null; }
export interface EventSectionProps<T> { event: EventSectionEvent; tickets: T[]; totalValueLabel?: string|null; defaultExpanded?: boolean; children: React.ReactNode; }
/** PRD 176: collapsible event group header (aria-expanded/controls) over its tickets. */
export function EventSection<T>({ event, tickets, totalValueLabel, defaultExpanded=true, children }: EventSectionProps<T>) {
  const [expanded,setExpanded]=useState(defaultExpanded); const panelId=useId();
  return (<section aria-label={`${event.title} tickets`} className="rounded-3xl bg-indigo-50/60">
    <h3><button type="button" aria-expanded={expanded} aria-controls={panelId} onClick={()=>setExpanded(v=>!v)} className="flex min-h-[44px] w-full flex-wrap items-center gap-2 rounded-xl px-4 py-3 text-left focus:outline-none focus:ring-2 focus:ring-indigo-500">
      <span className="min-w-0 flex-1"><span className="block truncate text-lg font-bold text-slate-900">{event.title}</span>
      <span className="block text-sm text-slate-500">{[event.date && !Number.isNaN(new Date(event.date).getTime()) ? formatUserDate(event.date, { withTime: true, timeZone: event.timezone }) : null, event.venue].filter(Boolean).join(' · ') || 'Event details'}</span></span>
      <span className="text-sm text-slate-600">{tickets.length} ticket{tickets.length!==1?'s':''}{totalValueLabel ? ` · ${totalValueLabel}` : ''}</span>
      <span aria-hidden="true">{expanded?'▾':'▸'}</span></button></h3>
    {expanded && <div id={panelId} className="space-y-4 p-4 pt-0">{tickets.length===0 ? <p className="text-sm text-slate-500">No tickets for this event.</p> : children}</div>}
  </section>);
}
export default EventSection;
