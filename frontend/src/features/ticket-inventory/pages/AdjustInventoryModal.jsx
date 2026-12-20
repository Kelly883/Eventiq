import React, { useState } from 'react';
import { inventoryErrorMessage } from '../services/inventoryService';
import { useAdjustInventory } from '../hooks/useAdjustInventory';
import AdjustInventoryForm from '../components/AdjustInventoryForm';

/**
 * Adjust allocated quantity for a ticket tier or pricing window.
 * Wired to PATCH /organizer/events/{eventId}/inventory/adjust via
 * AdjustInventoryForm (step 189 component).
 */
const AdjustInventoryModal = ({ eventId, tiers = [], initialTargetId = null, eventCapacity = null, onClose, onAdjusted }) => {
  const [serverErrors, setServerErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [saving, setSaving] = useState(false);
  const { adjust } = useAdjustInventory(eventId);

  const handleSubmit = async ({ tierIdOrWindowId, newQuantity, reason }) => {
    setSaving(true);
    setServerErrors({});
    setSubmitError(null);
    try {
      const result = await adjust({ tierIdOrWindowId, newQuantity, reason });
      onAdjusted?.(result);
      onClose?.();
    } catch (err) {
      const errors = err?.response?.data?.errors ?? {};
      const mapped = {};
      if (errors.newQuantity) mapped.newQuantity = [].concat(errors.newQuantity).join(' ');
      if (errors.reason) mapped.reason = [].concat(errors.reason).join(' ');
      if (errors.tierIdOrWindowId) mapped.target = [].concat(errors.tierIdOrWindowId).join(' ');
      setServerErrors(mapped);
      if (!Object.keys(mapped).length) {
        setSubmitError(inventoryErrorMessage(err, 'Failed to adjust inventory. Nothing was saved.'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-label="Adjust inventory"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-6 shadow-xl"
        onKeyDown={(e) => { if (e.key === 'Escape' && !saving) onClose?.(); }}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-slate-900">Adjust Inventory</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close"
            className="text-xl font-bold text-slate-400 hover:text-slate-600 disabled:opacity-50">×</button>
        </div>
        <AdjustInventoryForm
          tiers={tiers}
          initialTargetId={initialTargetId}
          eventCapacity={eventCapacity}
          onSubmit={handleSubmit}
          onCancel={onClose}
          isLoading={saving}
          serverErrors={serverErrors}
          submitError={submitError}
        />
      </div>
    </div>
  );
};

export default AdjustInventoryModal;
