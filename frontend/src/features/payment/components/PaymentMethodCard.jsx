import React, { useState } from 'react';
import SavedPaymentMethodCard, { methodTitle } from './SavedPaymentMethodCard';

/**
 * Saved payment method with actions (step 188; Paystack/Flutterwave
 * deviation — no Stripe). Remove asks for inline confirmation first.
 * onSetDefault(id) / onRemove(id) are the caller's real API calls.
 */
export default function PaymentMethodCard({ method, onSetDefault, onRemove, busy = false }) {
  const [confirming, setConfirming] = useState(false);
  const chargeable = method.chargeable === true && !method.isExpired;
  return (
    <SavedPaymentMethodCard method={method}>
      {confirming ? (
        <span role="alertdialog" aria-label={`Remove ${methodTitle(method)}?`} className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-700">Remove this method?</span>
          <button type="button" disabled={busy}
            onClick={() => { setConfirming(false); onRemove?.(method.id); }}
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
            Yes, remove
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirming(false)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            Cancel
          </button>
        </span>
      ) : (
        <>
          {!method.isDefault && onSetDefault && (
            <button type="button" disabled={busy || !chargeable}
              title={chargeable ? undefined : 'Only a chargeable method can be your default'}
              onClick={() => onSetDefault(method.id)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              Set as default
            </button>
          )}
          {onRemove && (
            <button type="button" disabled={busy} onClick={() => setConfirming(true)}
              aria-label={`Remove ${methodTitle(method)}`}
              className="rounded-lg px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50">
              Remove
            </button>
          )}
        </>
      )}
    </SavedPaymentMethodCard>
  );
}
