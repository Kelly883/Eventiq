import React from 'react';
export interface DuplicateFraudEvent { riskLevel?:string|null; previousCheckedInAt?:string|null; previousStaffName?:string|null; message?:string|null; ticketCode?:string|null; }
export interface DuplicateWarningProps { fraudEvent:DuplicateFraudEvent; onConfirmOverride?:()=>void; onCancel:()=>void; isLoading?:boolean; }
/**
 * PRD 178 duplicate warning. Override button renders ONLY when the
 * caller supplies a real authorized override handler — there is no
 * backend override endpoint today, so real pages omit it rather than
 * offering a fake admit.
 */
export const DuplicateWarning:React.FC<DuplicateWarningProps> = ({fraudEvent,onConfirmOverride,onCancel,isLoading=false})=>{
  const risk=String(fraudEvent.riskLevel||'high').toLowerCase();
  const style=risk==='low'?'border-amber-300 bg-amber-50 text-amber-900':risk==='medium'?'border-orange-300 bg-orange-50 text-orange-900':'border-red-300 bg-red-50 text-red-900';
  return (<div role="alert" className={`rounded-xl border p-4 ${style}`}>
    <p className="text-base font-bold">Duplicate check-in — do not admit again</p>
    <p className="mt-1 text-sm">Risk level: <strong className="capitalize">{risk}</strong>{fraudEvent.ticketCode?` · Ticket ${fraudEvent.ticketCode}`:''}</p>
    {fraudEvent.previousCheckedInAt&&<p className="text-sm">Previous check-in: {new Date(fraudEvent.previousCheckedInAt).toLocaleString()}{fraudEvent.previousStaffName?` by ${fraudEvent.previousStaffName}`:''}</p>}
    {fraudEvent.message&&<p className="text-sm">{fraudEvent.message}</p>}
    <div className="mt-3 flex flex-wrap gap-3">
      {onConfirmOverride&&<button type="button" onClick={onConfirmOverride} disabled={isLoading} aria-busy={isLoading} className="min-h-[48px] rounded-lg bg-red-700 px-5 font-bold text-white disabled:opacity-50">{isLoading?'Overriding…':'Override duplicate'}</button>}
      <button type="button" onClick={onCancel} className="min-h-[48px] rounded-lg border border-current px-5 font-bold">Dismiss</button>
    </div></div>);
};
export default DuplicateWarning;
