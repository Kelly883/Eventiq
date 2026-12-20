import React from 'react';

export type DeliveryMethod = 'email' | 'sms' | 'dashboard';
interface DeliveryMethodToggleProps {
  method: DeliveryMethod;
  isEnabled: boolean;
  isVerified?: boolean;
  onChange: (enabled: boolean) => void;
  onVerify?: () => void;
  disabled?: boolean;
  loading?: boolean;
  label?: string;
  className?: string;
}
const NAMES: Record<DeliveryMethod, string> = { email: 'Email', sms: 'SMS', dashboard: 'Dashboard' };

/** Accessible switch for a delivery method, with Verify Now when unverified. */
export const DeliveryMethodToggle: React.FC<DeliveryMethodToggleProps> = ({
  method, isEnabled, isVerified = true, onChange, onVerify, disabled = false, loading = false, label, className = '',
}) => {
  const name = label || NAMES[method];
  const blocked = disabled || loading;
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`}>
      <button type="button" role="switch" aria-checked={isEnabled} aria-label={`${name} delivery`}
        disabled={blocked} onClick={() => onChange(!isEnabled)}
        className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${isEnabled ? 'bg-indigo-600' : 'bg-slate-200'} ${blocked ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
        <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${isEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
      </button>
      <span className="text-sm text-slate-600">{loading ? 'Saving…' : isEnabled ? 'Enabled' : 'Disabled'}</span>
      {!isVerified && isEnabled && onVerify && (
        <button type="button" onClick={onVerify} disabled={blocked}
          className="text-sm font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50">
          Verify Now
        </button>
      )}
      {!isVerified && <span className="text-xs font-medium text-amber-700">Unverified</span>}
    </div>
  );
};
export default DeliveryMethodToggle;
