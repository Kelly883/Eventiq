import React from 'react';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';

export const CheckInStatsDisplay = ({ total = 0, checkedIn = 0, stats = null, isLoading = false, error = null, onRetry = null }) => {
  // PRD 178 stats-object form; flat props remain for existing callers.
  if (stats) { total = stats.totalCapacity ?? stats.total ?? total; checkedIn = stats.totalCheckedIn ?? stats.checkedIn ?? stats.checked_in ?? checkedIn; }
  const voidCount = stats?.totalVoid ?? stats?.void ?? stats?.void_count ?? null;
  const remaining = stats?.totalRemaining ?? stats?.remaining ?? Math.max(0, total - checkedIn);
  const queue = useOfflineSyncStore((state) => state.queue);
  const history = useOfflineSyncStore((state) => state.history);
  
  // The server count (refetched after every scan verdict) is the
  // source of truth. Session history is NOT added on top — once a
  // scan syncs it is already inside the server count, and history
  // also spans other events, so adding it double-counts.
  const pendingSyncCount = queue.length;
  const admittedThisSession = history.filter(h => h.status === 'synced').length;
  const liveCheckedIn = checkedIn;
  const percent = total > 0 ? Math.min(Math.round((liveCheckedIn / total) * 100), 100) : 0;

  if (isLoading) return (<div className="grid grid-cols-1 sm:grid-cols-3 gap-5" aria-busy="true">{[1,2,3].map(i=><div key={i} role="status" aria-label="Loading check-in statistics" className="h-28 animate-pulse rounded-2xl bg-slate-100" />)}</div>);
  if (error) return (<div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-800"><p>{error}</p>{onRetry && <button type="button" onClick={onRetry} className="mt-2 min-h-[48px] font-bold underline">Retry</button>}</div>);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-5" aria-label="Check-in statistics">
      {/* Percentage Circle Card */}
      <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center gap-4">
        <div className="relative flex items-center justify-center h-16 w-16 flex-shrink-0">
          <svg aria-hidden="true" className="h-full w-full transform -rotate-90">
            <circle
              cx="32"
              cy="32"
              r="28"
              stroke="#f1f5f9"
              strokeWidth="5"
              fill="transparent"
            />
            <circle
              cx="32"
              cy="32"
              r="28"
              stroke="#4f46e5"
              strokeWidth="5"
              fill="transparent"
              strokeDasharray={175.9}
              strokeDashoffset={175.9 - (175.9 * percent) / 100}
              className="transition-all duration-500 ease-out"
            />
          </svg>
          <span className="absolute text-xs font-black text-slate-800">{percent}%</span>
        </div>
        <div>
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">Attendance rate</span>
          <span className="text-xl font-extrabold text-slate-800">{liveCheckedIn} / {total}</span>
        </div>
      </div>

      {/* Offline Status Card */}
      <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center gap-4">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-amber-50 text-amber-600 border border-amber-100 font-bold">
          {pendingSyncCount}
        </div>
        <div>
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">Pending offline sync</span>
          <span className="text-lg font-bold text-slate-800">
            {pendingSyncCount > 0 ? `${pendingSyncCount} scan(s) queued — not admitted yet` : 'All synced'}
          </span>
          <span className="text-sm text-slate-500 block mt-0.5">
            {admittedThisSession} admitted this session
          </span>
        </div>
      </div>

      {/* Remaining Card — derived from the scoped event counts */}
      <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm flex items-center gap-4">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 text-lg">
          <svg aria-hidden="true" className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
        </div>
        <div>
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">Still expected</span>
          <span className="text-lg font-bold text-slate-800">{remaining}</span>
          <span className="text-sm text-emerald-700 font-semibold block mt-0.5">Tickets sold, not yet checked in{voidCount !== null ? ` · ${voidCount} void` : ''} · Capacity {total}</span>
        </div>
      </div>
    </div>
  );
};

export default CheckInStatsDisplay;
