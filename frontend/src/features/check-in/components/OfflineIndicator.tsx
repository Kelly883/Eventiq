import React from 'react';
export interface OfflineIndicatorProps { isOnline:boolean; lastSyncAt?:string|null; onSync?:()=>void; isSyncing?:boolean; queueCount?:number; }
/** PRD 177 sync status with manual sync (only when there is a real queue). */
export const OfflineIndicator:React.FC<OfflineIndicatorProps> = ({isOnline,lastSyncAt,onSync,isSyncing=false,queueCount=0})=>(
  <div role="status" aria-live="polite" className={`flex flex-wrap items-center gap-3 rounded-xl border p-4 ${isOnline?'border-green-200 bg-green-50 text-green-900':'border-red-200 bg-red-50 text-red-900'}`}>
    <span aria-hidden="true" className={`h-3 w-3 rounded-full ${isOnline?'bg-green-600':'bg-red-600'}`} />
    <span className="font-bold">{isOnline?'Online':"You're offline. Check-ins will be queued and synced when connection returns."}</span>
    <span className="text-sm">{lastSyncAt?`Last sync: ${new Date(lastSyncAt).toLocaleString()}`:'Last sync: not yet synced'}{queueCount>0?` · ${queueCount} scan(s) queued — not admitted yet`:''}</span>
    {onSync&&queueCount>0&&isOnline&&<button type="button" onClick={onSync} disabled={isSyncing} aria-busy={isSyncing} className="ml-auto min-h-[48px] rounded-lg bg-indigo-600 px-5 font-bold text-white disabled:opacity-50">{isSyncing?'Syncing…':`Sync Now (${queueCount})`}</button>}
  </div>);
export default OfflineIndicator;
