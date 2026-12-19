import React, { useMemo, useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

/**
 * Adjust allocated quantity for a ticket tier or one of its pricing windows.
 * Wired to PATCH /organizer/events/{eventId}/inventory/adjust
 * { tierIdOrWindowId, newQuantity, reason? } — see inventoryService.
 *
 * Props: eventId, tiers (detailed-inventory tiers incl. pricingWindows),
 * initialTargetId (tierId or windowId to preselect), onClose,
 * onAdjusted(result) — called after a successful save so the page refreshes.
 */
const AdjustInventoryModal = ({ eventId, tiers = [], initialTargetId = null, onClose, onAdjusted }) => {
  const targets = useMemo(() => {
    const list = [];
    for (const tier of tiers) {
      list.push({
        id: String(tier.tierId),
        label: tier.tierName ?? `Tier ${tier.tierId}`,
        allocated: tier.totalAllocated ?? tier.allocated ?? null,
        sold: tier.totalSold ?? tier.sold ?? 0,
      });
      for (const w of tier.pricingWindows ?? []) {
        list.push({
          id: String(w.windowId),
          label: `${tier.tierName ?? 'Tier'} — ${w.windowName ?? 'pricing window'}`,
          allocated: w.quantityLimit ?? null,
          sold: w.quantitySold ?? 0,
        });
      }
    }
    return list;
  }, [tiers]);

  const [targetId, setTargetId] = useState(
    () => String(initialTargetId ?? targets[0]?.id ?? ''),
  );
  const target = targets.find((t) => t.id === targetId) ?? null;
  const [newQuantity, setNewQuantity] = useState(() =>
    target?.allocated != null ? String(target.allocated) : '',
  );
  const [reason, setReason] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [saving, setSaving] = useState(false);

  const selectTarget = (id) => {
    setTargetId(id);
    const next = targets.find((t) => t.id === id);
    setNewQuantity(next?.allocated != null ? String(next.allocated) : '');
    setFieldErrors({});
    setSubmitError(null);
  };

  const validate = () => {
    const errors = {};
    if (!targetId) errors.target = 'Choose a ticket tier or pricing window.';
    const qty = Number(newQuantity);
    if (newQuantity === '' || !Number.isInteger(qty) || qty < 0) {
      errors.newQuantity = 'Enter a whole number of 0 or more.';
    } else if (target && qty < target.sold) {
      errors.newQuantity = `New quantity cannot be less than already sold (${target.sold}).`;
    }
    if (reason.length > 500) errors.reason = 'Reason must be 500 characters or fewer.';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0 ? qty : null;
  };

  const handleSave = async () => {
    const qty = validate();
    if (qty === null) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const result = await inventoryService.adjustInventory(eventId, {
        tierIdOrWindowId: targetId,
        newQuantity: qty,
        reason: reason.trim() || undefined,
      });
      onAdjusted?.(result);
      onClose?.();
    } catch (err) {
      const serverErrors = err?.response?.data?.errors ?? {};
      const mapped = {};
      if (serverErrors.newQuantity) mapped.newQuantity = [].concat(serverErrors.newQuantity).join(' ');
      if (serverErrors.reason) mapped.reason = [].concat(serverErrors.reason).join(' ');
      if (serverErrors.tierIdOrWindowId) mapped.target = [].concat(serverErrors.tierIdOrWindowId).join(' ');
      setFieldErrors(mapped);
      if (!Object.keys(mapped).length) {
        setSubmitError(inventoryErrorMessage(err, 'Failed to adjust inventory. Nothing was saved.'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label="Adjust inventory">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold text-slate-900">Adjust Inventory</h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="text-slate-400 hover:text-slate-600 text-xl font-bold disabled:opacity-50">×</button>
        </div>

        {targets.length === 0 ? (
          <p className="text-sm text-slate-600">
            This event has no ticket tiers with inventory yet, so there is nothing to adjust.
            Create a ticket tier first.
          </p>
        ) : (
          <div className="space-y-4">
            <div>
              <label htmlFor="adjust-target" className="block text-sm font-medium text-slate-700 mb-1">Ticket tier / pricing window</label>
              <select id="adjust-target" value={targetId} onChange={(e) => selectTarget(e.target.value)} disabled={saving} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
              {fieldErrors.target && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.target}</p>}
              {target && (
                <p className="mt-1 text-xs text-slate-500">
                  Currently allocated: {target.allocated ?? '—'} · Sold: {target.sold}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="adjust-quantity" className="block text-sm font-medium text-slate-700 mb-1">New allocated quantity</label>
              <input
                id="adjust-quantity" type="number" min="0" step="1" inputMode="numeric"
                value={newQuantity} onChange={(e) => setNewQuantity(e.target.value)} disabled={saving}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              {fieldErrors.newQuantity && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.newQuantity}</p>}
            </div>
            <div>
              <label htmlFor="adjust-reason" className="block text-sm font-medium text-slate-700 mb-1">Reason (optional, recorded in the audit log)</label>
              <textarea
                id="adjust-reason" value={reason} maxLength={500} rows={2}
                onChange={(e) => setReason(e.target.value)} disabled={saving}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              {fieldErrors.reason && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.reason}</p>}
            </div>
            {submitError && <p role="alert" className="text-sm text-red-600">{submitError}</p>}
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          {targets.length > 0 && (
            <button type="button" onClick={handleSave} disabled={saving} className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-bold shadow-sm hover:bg-indigo-700 disabled:opacity-50">
              {saving ? 'Saving…' : 'Save Adjustment'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default AdjustInventoryModal;
