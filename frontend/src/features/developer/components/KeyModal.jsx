import React, { useEffect, useRef } from 'react';
import CopyButton from './CopyButton';

/** One-time reveal of a raw API key / webhook secret. */
export default function KeyModal({ rawKey, title = 'Your API key', onClose }) {
  const doneRef = useRef(null);
  useEffect(() => { doneRef.current?.focus(); }, []);
  if (!rawKey) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div role="alertdialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose?.(); }}>
        <h3 className="text-lg font-bold text-slate-900">{title}</h3>
        <p className="mt-1 text-sm text-slate-500">
          This is the only time you'll see this key. Copy it now and store it somewhere safe.
        </p>
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <code className="break-all font-mono text-sm text-slate-800">{rawKey}</code>
        </div>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <CopyButton text={rawKey} label="Copy to Clipboard" />
          <button ref={doneRef} type="button" onClick={onClose}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">Done</button>
        </div>
      </div>
    </div>
  );
}
