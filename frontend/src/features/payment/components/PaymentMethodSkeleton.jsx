import React from 'react';

/** Loading placeholder mirroring PaymentMethodCard's layout. */
export default function PaymentMethodSkeleton({ count = 3 }) {
  return (
    <div role="status" aria-label="Loading payment methods" aria-busy="true" className="space-y-3">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} data-testid="payment-method-skeleton"
          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div className="space-y-2">
            <div className="h-4 w-36 animate-pulse rounded bg-slate-200 motion-reduce:animate-none" />
            <div className="h-3 w-24 animate-pulse rounded bg-slate-100 motion-reduce:animate-none" />
          </div>
          <div className="h-8 w-20 animate-pulse rounded-lg bg-slate-100 motion-reduce:animate-none" />
        </div>
      ))}
      <span className="sr-only">Loading payment methods…</span>
    </div>
  );
}
