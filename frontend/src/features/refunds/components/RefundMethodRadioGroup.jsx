import React from 'react';
import { REFUND_METHOD_LABELS, REFUND_METHOD_DESCRIPTIONS } from './RefundMethodBadge';
export const ALL_REFUND_METHODS = Object.keys(REFUND_METHOD_LABELS);
const RefundMethodRadioGroup = ({ methods, value, onChange, error, name = 'refund-method' }) => {
  const allowed = (Array.isArray(methods) && methods.length ? methods : ALL_REFUND_METHODS)
    .filter((m) => REFUND_METHOD_LABELS[m]);
  const options = allowed.length ? allowed : ALL_REFUND_METHODS;
  return (
    <fieldset aria-invalid={Boolean(error)}>
      <legend className="mb-2 text-sm font-medium text-slate-700">Refund Method</legend>
      <div className="space-y-2">
        {options.map((m) => (
          <label key={m} className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${value === m ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:bg-slate-50'}`}>
            <input type="radio" name={name} value={m} checked={value === m}
              onChange={() => onChange(m)} className="mt-0.5 h-4 w-4 accent-indigo-600" />
            <span><span className="font-medium text-slate-900">{REFUND_METHOD_LABELS[m]}</span>
              <span className="block text-slate-500">{REFUND_METHOD_DESCRIPTIONS[m]}</span></span>
          </label>))}
      </div>
      {error && <p className="mt-1 text-xs text-red-600" role="alert">{error}</p>}
    </fieldset>);
};
export default RefundMethodRadioGroup;
