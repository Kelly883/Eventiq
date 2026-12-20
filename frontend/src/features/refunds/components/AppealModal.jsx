import React, { useEffect, useRef } from 'react';
const MAX = 1000;
const AppealModal = ({ isOpen, onClose, onSubmit, reason = '', setReason, submitting = false, error = null, refund }) => {
  const ref = useRef(null);
  useEffect(() => {
    if (!isOpen) return undefined;
    ref.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !submitting) onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, submitting]);
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="appeal-title">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h2 id="appeal-title" className="text-lg font-bold text-slate-900">Appeal this decision</h2>
        <p className="mt-1 text-sm text-slate-500">
          Explain why this refund{refund?.referenceNumber ? ` (${refund.referenceNumber})` : ''} should be reconsidered. The request returns to pending for review.
        </p>
        <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="appeal-reason">
          Appeal reason <span className="text-red-500">*</span>
        </label>
        <textarea ref={ref} id="appeal-reason" value={reason} aria-describedby="appeal-counter"
          onChange={(e) => setReason(e.target.value)} rows={4} maxLength={MAX}
          className="mt-1 w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          placeholder="Why should this be reconsidered?" />
        <p id="appeal-counter" className="mt-1 text-right text-xs text-slate-500">{reason.length}/{MAX}</p>
        {error && <p className="mt-2 text-sm text-red-600" role="alert">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={submitting}
            className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={onSubmit} disabled={submitting || !reason?.trim()} aria-busy={submitting}
            className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
            {submitting ? 'Submitting…' : 'Submit appeal'}
          </button>
        </div>
      </div>
    </div>);
};
export default AppealModal;
