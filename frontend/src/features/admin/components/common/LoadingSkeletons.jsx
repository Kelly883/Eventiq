import React from 'react';
export const MetricCardSkeleton = ({ count = 3 }) => (
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="status" aria-label="Loading metrics" aria-busy="true">
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="animate-pulse rounded-lg border bg-white p-4">
        <div className="h-3 w-1/2 rounded bg-slate-200" /><div className="mt-3 h-7 w-2/3 rounded bg-slate-200" />
      </div>))}
  </div>);
export const TableRowSkeleton = ({ rows = 5 }) => (
  <div className="space-y-2" role="status" aria-label="Loading table" aria-busy="true">
    {Array.from({ length: rows }, (_, i) => <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />)}
  </div>);
export const ActivityItemSkeleton = ({ count = 3 }) => (
  <div className="space-y-3" role="status" aria-label="Loading activity" aria-busy="true">
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="flex animate-pulse items-center gap-3">
        <div className="h-8 w-8 rounded-full bg-slate-200" /><div className="h-3 flex-1 rounded bg-slate-200" />
      </div>))}
  </div>);
export const LoadingSkeletons = ({ variant = 'metric' }) => (
  variant === 'table' ? <TableRowSkeleton /> : variant === 'activity' ? <ActivityItemSkeleton /> : <MetricCardSkeleton />);
export default LoadingSkeletons;
