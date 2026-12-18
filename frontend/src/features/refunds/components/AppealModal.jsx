import React from 'react';

const AppealModal = ({ isOpen, onClose, onSubmit, reason, setReason, submitting = false, error = null }) => {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Appeal refund decision">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h2 className="text-lg font-bold text-slate-900">Appeal this decision</h2>
        <p className="mt-1 text-sm text-slate-500">
          Explain why this refund should be reconsidered. The request returns to pending for review.
        </p>
        <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="appeal-reason">
          Appeal reason <span className="text-red-500">*</span>
        </label>
        <textarea
          id="appeal-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={4}
          maxLength={1000}
          className="mt-1 w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          placeholder="Why should this be reconsidered?"
        />
        {error && <p className="mt-2 text-sm text-red-600" role="alert">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={submitting}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={onSubmit} disabled={submitting || !reason?.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
            {submitting ? 'Submitting…' : 'Submit appeal'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AppealModal;
