import React, { useEffect, useRef } from 'react';

/**
 * Confirmation modal for destructive actions (event deletion by default).
 * Accepts both the PRD prop names (eventTitle / onCancel) and the legacy
 * names (title/message / onClose). Focus is trapped, Escape and backdrop
 * click cancel, and nothing dismisses while a delete is in flight.
 */
const DeleteConfirmationModal = ({
  isOpen, onClose, onCancel, onConfirm,
  title = 'Delete confirmation', message, eventTitle,
  confirmLabel = 'Delete', cancelLabel = 'Cancel',
  isLoading = false, isDeleting,
}) => {
  const modalRef = useRef(null);
  const cancelRef = useRef(null);
  const previousActiveElement = useRef(null);
  const loading = isLoading || !!isDeleting;
  const close = onCancel || onClose;
  const body = message || (eventTitle
    ? `Are you sure you want to delete "${eventTitle}"? This action cannot be undone.`
    : 'Are you sure you want to delete this event? This action cannot be undone.');

  useEffect(() => {
    if (!isOpen) return undefined;
    previousActiveElement.current = document.activeElement;
    cancelRef.current?.focus();
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!loading) close?.();
        return;
      }
      if (e.key !== 'Tab' || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previousActiveElement.current?.focus?.();
    };
  }, [isOpen, close, loading]);

  if (!isOpen) return null;
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true"
      aria-labelledby="delete-modal-title" aria-describedby="delete-modal-message"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !loading) close?.(); }}>
      <div className="modal-content" ref={modalRef}>
        <h2 id="delete-modal-title" className="modal-title">{title}</h2>
        <p id="delete-modal-message" className="modal-message">{body}</p>
        <div className="modal-actions">
          <button type="button" ref={cancelRef} onClick={() => close?.()} disabled={loading} className="modal-cancel">{cancelLabel}</button>
          <button type="button" onClick={onConfirm} disabled={loading} aria-busy={loading || undefined} className="modal-confirm modal-confirm--danger">
            {loading ? 'Deleting...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
export default DeleteConfirmationModal;
