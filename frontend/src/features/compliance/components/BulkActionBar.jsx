import React, { useEffect, useRef, useState } from 'react';
import { complianceErrorMessage } from '../utils/complianceErrors';
export const ALLOWED_AUDIT_TAGS = ['reviewed', 'flagged', 'resolved', 'false_positive', 'needs_investigation'];
/**
 * Bulk toolbar: Tag for Review (modal: allowed tag + notes ≤500,
 * validated), Export selected (legacy onAction), Clear Selection.
 */
const BulkActionBar = ({ loading, selectedCount = 0, onTag, onClearSelection, onAction }) => {
  const [open, setOpen] = useState(false);
  const [tag, setTag] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const tagRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    tagRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !submitting) setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, submitting]);
  if (!selectedCount) return <div className="text-sm text-gray-500">Select logs to bulk update</div>;
  const submit = async () => {
    if (submitting) return;
    if (!tag.trim()) { setError('Tag is required.'); return; }
    if (notes.length > 500) { setError('Notes must be 500 characters or fewer.'); return; }
    setError(null);
    setSubmitting(true);
    try {
      if (onTag) await onTag(tag, notes.trim() || undefined);
      else await onAction?.('tag', { tag, notes: notes.trim() || undefined });
      setOpen(false); setTag(''); setNotes('');
    } catch (e) { setError(complianceErrorMessage(e, 'Tagging failed.')); } finally { setSubmitting(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-3" role="toolbar" aria-label="Bulk actions">
      <div className="text-sm text-gray-700" aria-live="polite">{selectedCount} selected</div>
      <button type="button" disabled={loading} onClick={() => setOpen(true)}
        className="min-h-[44px] rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-50">Tag for Review</button>
      {onAction && (
        <button type="button" disabled={loading} onClick={() => onAction('export')}
          className="min-h-[44px] rounded border bg-white px-3 py-1.5 text-sm text-gray-900 disabled:opacity-50">Export selected</button>)}
      {(onClearSelection || onAction) && (
        <button type="button" disabled={loading} onClick={() => (onClearSelection ? onClearSelection() : onAction('clear'))}
          className="min-h-[44px] rounded px-3 py-1.5 text-sm font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-50">Clear Selection</button>)}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="bulk-tag-title">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <h2 id="bulk-tag-title" className="text-lg font-bold text-slate-900">Tag {selectedCount} log{selectedCount === 1 ? '' : 's'} for review</h2>
            <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="bulk-tag-name">Tag <span className="text-red-500">*</span></label>
            <select ref={tagRef} id="bulk-tag-name" value={tag} onChange={(e) => setTag(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-lg border px-3 py-2 text-sm">
              <option value="">Select a tag</option>
              {ALLOWED_AUDIT_TAGS.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
            </select>
            <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="bulk-tag-notes">Notes</label>
            <textarea id="bulk-tag-notes" value={notes} maxLength={500} rows={3} aria-describedby="bulk-tag-counter"
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm" placeholder="Why are these flagged?" />
            <p id="bulk-tag-counter" className="mt-1 text-right text-xs text-slate-500">{notes.length}/500</p>
            {error && <p className="mt-2 text-sm text-red-600" role="alert">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} disabled={loading || submitting}
                className="min-h-[44px] rounded-lg border px-4 py-2 text-sm">Cancel</button>
              <button type="button" onClick={submit} disabled={loading || submitting || !tag}
                className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {loading || submitting ? 'Tagging…' : 'Tag logs'}</button>
            </div>
          </div>
        </div>)}
    </div>);
};
export { BulkActionBar };
export default BulkActionBar;
