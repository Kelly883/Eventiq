import React from 'react';

/**
 * Confirmation dialog for destructive / money-moving admin actions.
 * Replaces single-click actions and window.confirm: the admin sees the
 * side effects, must type a reason when requireReason is set (sent to
 * the API for the audit trail), and focus is moved into the dialog and
 * restored to the invoking control on close.
 */
export const ConfirmDialog = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  destructive = false,
  requireReason = false,
  reasonLabel = 'Reason (recorded in the audit log)',
  reasonPlaceholder = '',
  initialReason = '',
  busy = false,
  error = '',
  onConfirm,
  onCancel,
}) => {
  const [reason, setReason] = React.useState(initialReason);
  const reasonRef = React.useRef(null);
  const confirmRef = React.useRef(null);
  const restoreFocusRef = React.useRef(null);
  const submittedRef = React.useRef(false);

  React.useEffect(() => {
    if (!open) return undefined;
    submittedRef.current = false;
    setReason(initialReason);
    restoreFocusRef.current = document.activeElement;
    const target = requireReason ? reasonRef.current : confirmRef.current;
    target?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      restoreFocusRef.current?.focus?.();
    };
    // initialReason intentionally read once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;
  const reasonMissing = requireReason && !reason.trim();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel?.();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-desc"
        className="w-full min-w-0 max-w-md rounded-lg bg-white p-5 shadow-xl"
      >
        <h2 id="confirm-dialog-title" className="text-lg font-semibold text-gray-900">
          {title}
        </h2>
        {description && (
          <div id="confirm-dialog-desc" className="mt-2 text-sm text-gray-600">
            {description}
          </div>
        )}
        {(requireReason || reasonLabel) && (
          <div className="mt-4">
            <label htmlFor="confirm-dialog-reason" className="mb-1 block text-sm font-medium text-gray-700">
              {reasonLabel}
              {requireReason ? ' *' : ''}
            </label>
            <textarea
              id="confirm-dialog-reason"
              ref={reasonRef}
              className="w-full rounded border border-gray-300 px-3 py-2 text-sm"
              rows={3}
              maxLength={1000}
              value={reason}
              disabled={busy}
              placeholder={reasonPlaceholder}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        )}
        {error && (
          <p className="mt-3 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center rounded border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 hover:bg-gray-50 disabled:opacity-50"
            disabled={busy}
            onClick={() => onCancel?.()}
          >
            Cancel
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={`min-h-[44px] inline-flex items-center justify-center rounded px-3 py-1.5 text-sm text-white disabled:opacity-50 ${
              destructive ? 'bg-red-600 hover:bg-red-700' : 'bg-gray-900 hover:bg-gray-800'
            }`}
            disabled={busy || reasonMissing}
            onClick={() => {
              // Guard the double-click window before the parent's busy
              // state re-renders this button disabled.
              if (busy || submittedRef.current) return;
              submittedRef.current = true;
              onConfirm?.(reason.trim());
            }}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
