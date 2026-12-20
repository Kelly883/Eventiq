import React from 'react';

/** Shimmer placeholder rows for tables/forms while loading. */
export default function LoadingSkeletons({ rows = 4, label = 'Loading' }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="space-y-3 p-5">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} data-testid="skeleton-row" className="h-10 animate-pulse rounded-lg bg-slate-100 motion-reduce:animate-none" />
      ))}
      <span className="sr-only">{label}…</span>
    </div>
  );
}
