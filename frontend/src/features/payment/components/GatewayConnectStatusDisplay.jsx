import React from 'react';

const STATUS_META = {
  enabled: { label: 'Connected & active', tone: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    helper: 'Your subaccount is active. Payments are split to your payouts whenever supported.' },
  pending: { label: 'Pending verification', tone: 'bg-amber-50 text-amber-700 ring-amber-200',
    helper: 'Setup is in progress with the gateway. Check back after verification completes.' },
  disabled: { label: 'Disabled', tone: 'bg-rose-50 text-rose-700 ring-rose-200',
    helper: 'Payments to this subaccount are paused. Contact Eventiq support to re-enable.' },
  not_connected: { label: 'Not connected', tone: 'bg-slate-100 text-slate-600 ring-slate-200',
    helper: 'No gateway subaccount is configured yet, so ticket payments are not split to you automatically. ' +
      'Subaccounts are set up by Eventiq during organizer onboarding — there is no self-serve connect flow yet. ' +
      'Email support@eventiq.com to request onboarding. You can still add the bank account payouts are sent to below.' },
};

/**
 * Organizer gateway subaccount status (step 188 ConnectStatusDisplay,
 * Paystack/Flutterwave deviation: no Stripe Connect, no self-serve
 * connect/disconnect — onboarding is via Eventiq, stated honestly).
 * Masked subaccount code only; never secrets.
 */
export default function GatewayConnectStatusDisplay({ gatewayName, badgeClass, status, businessName,
  subaccountCode, recipientCode, recipientLabel = 'Recipient', connectedAt }) {
  const meta = STATUS_META[status] ?? STATUS_META.not_connected;
  const masked = subaccountCode
    ? (subaccountCode.length > 8 ? `${subaccountCode.slice(0, 8)}…` : subaccountCode)
    : '—';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${badgeClass ?? 'bg-slate-100 text-slate-700 ring-slate-200'}`}>
          {gatewayName}
        </span>
        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${meta.tone}`}>
          {meta.label}
        </span>
      </div>
      <dl className="mt-4 space-y-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 text-slate-500">Business name</dt>
          <dd className="min-w-0 break-words text-right font-semibold text-slate-900">{businessName || '—'}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500">Subaccount</dt>
          <dd className="min-w-0 break-all text-right font-mono text-xs text-slate-700">{masked}</dd>
        </div>
        {recipientCode && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-500">{recipientLabel}</dt>
            <dd className="min-w-0 break-all text-right font-mono text-xs text-slate-700">{recipientCode}</dd>
          </div>
        )}
        {connectedAt && (
          <div className="flex items-center justify-between gap-3">
            <dt className="text-slate-500">Connected at</dt>
            <dd className="text-slate-700">{new Date(connectedAt).toLocaleDateString()}</dd>
          </div>
        )}
      </dl>
      <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">{meta.helper}</p>
    </div>
  );
}
