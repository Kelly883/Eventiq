import React from 'react';
import { DeliveryStatusBadge, type DeliveryStatus } from './DeliveryStatusBadge';
import { DeliveryMethodToggle, type DeliveryMethod } from './DeliveryMethodToggle';

interface DeliveryMethodCardProps {
  method: DeliveryMethod;
  isEnabled?: boolean;
  isVerified?: boolean;
  recipient?: string | null;
  /** Live delivery status for this channel (sent/pending/unknown…). */
  deliveryStatus?: DeliveryStatus | null;
  deliveryStatusLabel?: string;
  detail?: string | null;
  onToggle?: (enabled: boolean) => void;
  onVerify?: () => void;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  loading?: boolean;
  className?: string;
}
const NAMES: Record<DeliveryMethod, string> = { email: 'Email', sms: 'SMS', dashboard: 'Dashboard' };
const RECIPIENT_LABELS: Record<DeliveryMethod, string> = { email: 'Email', sms: 'Phone', dashboard: 'Account' };

const MethodIcon = ({ method }: { method: DeliveryMethod }) => {
  const cls = 'h-6 w-6 text-indigo-600';
  const common = { className: cls, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (method === 'email') return (<svg {...common}><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-10 6L2 7" /></svg>);
  if (method === 'sms') return (<svg {...common}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>);
  return (<svg {...common}><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 21V9" /></svg>);
};

/** One delivery channel: icon, recipient, verification/delivery status, actions. */
export const DeliveryMethodCard: React.FC<DeliveryMethodCardProps> = ({
  method, isEnabled = true, isVerified, recipient, deliveryStatus, deliveryStatusLabel, detail,
  onToggle, onVerify, actionLabel, onAction, actionDisabled = false, loading = false, className = '',
}) => {
  if (loading) {
    return (
      <div role="status" aria-label={`Loading ${NAMES[method]} delivery`} className={`rounded-xl border border-slate-200 bg-white p-4 ${className}`}>
        <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200" />
        <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-200" />
      </div>
    );
  }
  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 ${className}`}>
      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-indigo-50">
        <MethodIcon method={method} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-slate-900">{NAMES[method]}{!isEnabled ? ' (disabled)' : ''}</p>
        <p className="truncate text-sm text-slate-500">
          {recipient ? `${RECIPIENT_LABELS[method]}: ${recipient}` : detail || 'Status not reported'}
        </p>
        {recipient && detail && <p className="truncate text-xs text-slate-400">{detail}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {deliveryStatus !== undefined && (
          <DeliveryStatusBadge status={deliveryStatus} label={deliveryStatusLabel} size="sm" />
        )}
        {isVerified !== undefined && deliveryStatus === undefined && (
          <span className={`inline-flex items-center rounded-md px-2 py-1 text-xs font-medium ${!isEnabled ? 'bg-slate-100 text-slate-600' : isVerified ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>
            {!isEnabled ? 'Disabled' : isVerified ? 'Verified' : 'Unverified'}
          </span>
        )}
        {onToggle && (
          <DeliveryMethodToggle method={method} isEnabled={isEnabled} isVerified={isVerified ?? true}
            onChange={onToggle} onVerify={onVerify} />
        )}
        {!onToggle && isVerified === false && isEnabled && onVerify && (
          <button type="button" onClick={onVerify} className="inline-flex min-h-[44px] items-center px-2 text-sm font-medium text-indigo-600 hover:text-indigo-800">
            Verify Now
          </button>
        )}
        {actionLabel && onAction && (
          <button type="button" onClick={onAction} disabled={actionDisabled}
            className="inline-flex min-h-[44px] items-center px-2 text-sm font-bold text-indigo-600 hover:text-indigo-800 disabled:opacity-50">
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
};
export default DeliveryMethodCard;
