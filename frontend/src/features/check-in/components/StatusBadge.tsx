import React from 'react';
export type CheckInStatus = 'valid'|'checked_in'|'void'|'expired'|'fraud_flagged'|'held'|'unknown'|(string&{});
const STYLES:Record<string,string>={valid:'bg-green-100 text-green-800 border-green-300',checked_in:'bg-amber-100 text-amber-900 border-amber-300',void:'bg-red-100 text-red-800 border-red-300',expired:'bg-slate-200 text-slate-700 border-slate-400',fraud_flagged:'bg-red-100 text-red-800 border-red-300',held:'bg-red-100 text-red-800 border-red-300',unknown:'bg-slate-100 text-slate-700 border-slate-300'};
const LABELS:Record<string,string>={valid:'Valid',checked_in:'Already checked in',void:'Void — this ticket is invalid',expired:'QR code expired',fraud_flagged:'Fraud flagged — do not admit',held:'Held — do not admit',unknown:'Unknown'};
/** PRD 177/178 status badge: text + colour (never colour alone). */
export const StatusBadge:React.FC<{status?:CheckInStatus|null;checkedInAt?:string|null}> = ({status,checkedInAt})=>{
  const key=String(status||'unknown').toLowerCase().replace(/[ -]/g,'_');
  const time=checkedInAt?new Date(checkedInAt):null;
  const suffix=key==='checked_in'&&time&&!Number.isNaN(time.getTime())?` at ${time.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}`:'';
  return <span role="status" className={`inline-flex min-h-[32px] items-center rounded-full border px-3 py-1 text-sm font-bold ${STYLES[key]||STYLES.unknown}`}>{LABELS[key]||key.replace(/_/g,' ')}{suffix}</span>;
};
export default StatusBadge;
