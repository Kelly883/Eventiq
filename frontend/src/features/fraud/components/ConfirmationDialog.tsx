import React, { useEffect, useRef } from 'react';

export interface ConfirmationDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: () => void;
  onCancel: () => void;
  isLoading?: boolean;
  isDangerous?: boolean;
}

/** Modal confirmation for destructive review actions (Escape cancels). */
export function ConfirmationDialog({ isOpen, title, message, confirmText = 'Confirm', cancelText = 'Cancel', onConfirm, onCancel, isLoading = false, isDangerous = false }: ConfirmationDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isOpen) return undefined;
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isLoading) onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, isLoading, onCancel]);
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-2 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !isLoading) onCancel(); }}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message"
        className="max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-md overflow-y-auto overscroll-contain rounded-xl bg-white p-4 shadow-2xl sm:p-6">
        <h2 id="confirm-title" className="break-words text-lg font-bold text-slate-900">{title}</h2>
        <p id="confirm-message" className="mt-2 break-words text-sm text-slate-600">{message}</p>
        <div className="mt-6 flex flex-col-reverse gap-3 min-[420px]:flex-row">
          <button type="button" onClick={onCancel} disabled={isLoading}
            className="flex-1 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
            {cancelText}
          </button>
          <button ref={confirmRef} type="button" onClick={onConfirm} disabled={isLoading}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${isDangerous ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
            {isLoading ? 'Working…' : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
export default ConfirmationDialog;
