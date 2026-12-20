import React from 'react';
import { useReducedMotion } from '@/features/dashboard/hooks/useReducedMotion';

const relative = (ts) => {
  if (!ts) return null;
  const time = new Date(ts).getTime();
  if (!Number.isFinite(time)) return null;
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
};

/** Live badge; pass isLive={false} when auto-refresh is off/paused. */
const LiveIndicator = ({ isLive = true, lastUpdatedAt }) => {
  const reducedMotion = useReducedMotion();
  const updated = relative(lastUpdatedAt);
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-xs font-medium ${isLive
        ? `border-emerald-200 bg-emerald-100 text-emerald-600 ${reducedMotion ? '' : 'animate-pulse'}`
        : 'border-slate-200 bg-slate-100 text-slate-500'}`}
      aria-live="polite"
      aria-label={isLive ? `Live${updated ? `, updated ${updated}` : ''}` : 'Not live'}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-emerald-500' : 'bg-slate-400'}`} aria-hidden="true" />
      {isLive ? 'Live' : 'Paused'}
      {updated && <span className="opacity-75">· {updated}</span>}
    </span>
  );
};
export default LiveIndicator;
