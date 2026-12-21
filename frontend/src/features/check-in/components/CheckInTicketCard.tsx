import React from 'react';
import StatusBadge from './StatusBadge';
export interface CheckInTicket { id:string|number; ticketId?:string|null; attendeeName?:string|null; attendeeEmail?:string|null; tier?:string|null; tierName?:string|null; eventTitle?:string|null; status?:string|null; checkedInAt?:string|null; fraudHeld?:boolean; }
export interface CheckInTicketCardProps { ticket:CheckInTicket; status?:string|null; onCheckIn?:(ticket:CheckInTicket)=>void; onVoid?:(ticket:CheckInTicket)=>void; isLoading?:boolean; disabled?:boolean; }
/** PRD 177/178 ticket card for scan/search results. Fraud-held never offers check-in. */
export const CheckInTicketCard:React.FC<CheckInTicketCardProps> = ({ticket,status,onCheckIn,onVoid,isLoading=false,disabled=false})=>{
  const effective=ticket.fraudHeld?'fraud_flagged':(status||(ticket.checkedInAt?'checked_in':ticket.status||'valid'));
  const canCheckIn=Boolean(onCheckIn)&&effective==='valid'&&!ticket.fraudHeld;
  return (<article aria-label={`Ticket ${ticket.ticketId||ticket.id}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
    <div className="min-w-0 flex-1">
      <p className="truncate text-base font-bold text-slate-900">{ticket.attendeeName||'Unknown attendee'}</p>
      <p className="text-sm text-slate-600 [overflow-wrap:anywhere]">{[ticket.tierName||ticket.tier,ticket.eventTitle,ticket.ticketId||`#${ticket.id}`,ticket.attendeeEmail].filter(Boolean).join(' · ')}</p>
      {ticket.checkedInAt&&<p className="text-sm text-slate-600">Checked in: {new Date(ticket.checkedInAt).toLocaleString()}</p>}
      {ticket.fraudHeld&&<p className="text-sm font-semibold text-red-700">Held for review — do not admit. Refer to a supervisor.</p>}
    </div>
    <StatusBadge status={effective} checkedInAt={ticket.checkedInAt} />
    {canCheckIn&&<button type="button" onClick={()=>onCheckIn?.(ticket)} disabled={disabled||isLoading} aria-busy={isLoading} className="min-h-[48px] min-w-[48px] rounded-lg bg-indigo-600 px-5 text-base font-bold text-white hover:bg-indigo-700 disabled:opacity-50">{isLoading?'Verifying…':'Check In'}</button>}
    {onVoid&&effective!=='void'&&<button type="button" onClick={()=>onVoid(ticket)} disabled={disabled||isLoading} className="min-h-[48px] min-w-[48px] rounded-lg bg-red-600 px-5 text-base font-bold text-white hover:bg-red-700 disabled:opacity-50">Mark Void</button>}
  </article>);
};
export { CheckInTicketCard as TicketCard };
export default CheckInTicketCard;
