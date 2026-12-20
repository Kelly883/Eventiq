import React, { useMemo, useState } from 'react';

/**
 * Adjust-quantity form used inside AdjustInventoryModal.
 * targets derived from tiers (+ pricing windows). Validates whole
 * number >= 0, not below sold, and <= eventCapacity when provided
 * (server also enforces capacity/sold — its errors map via serverErrors).
 * onSubmit({ tierIdOrWindowId, newQuantity, reason }) may throw an
 * axios-style error; field errors are surfaced by the caller through
 * the `serverErrors`/`submitError` props.
 */
const AdjustInventoryForm = ({ tiers = [], initialTargetId = null, eventCapacity = null,
  onSubmit, onCancel, isLoading = false, serverErrors = {}, submitError = null, onFieldChange }) => {
  const targets = useMemo(() => {
    const list = [];
    for (const tier of tiers) {
      list.push({ id: String(tier.tierId), label: tier.tierName ?? `Tier ${tier.tierId}`,
        allocated: tier.totalAllocated ?? tier.allocated ?? null, sold: tier.totalSold ?? tier.sold ?? 0 });
      for (const w of tier.pricingWindows ?? []) {
        list.push({ id: String(w.windowId),
          label: `${tier.tierName ?? 'Tier'} — ${w.windowName ?? 'pricing window'}`,
          allocated: w.quantityLimit ?? null, sold: w.quantitySold ?? 0 });
      }
    }
    return list;
  }, [tiers]);

  const [targetId, setTargetId] = useState(() => String(initialTargetId ?? targets[0]?.id ?? ''));
  const target = targets.find((t) => t.id === targetId) ?? null;
  const [newQuantity, setNewQuantity] = useState(() => {
    const t = targets.find((x) => x.id === String(initialTargetId ?? targets[0]?.id ?? ''));
    return t?.allocated != null ? String(t.allocated) : '';
  });
  const [reason, setReason] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const errors = { ...serverErrors, ...fieldErrors };

  const selectTarget = (id) => {
    setTargetId(id);
    const next = targets.find((t) => t.id === id);
    setNewQuantity(next?.allocated != null ? String(next.allocated) : '');
    setFieldErrors({});
  };
  const step = (delta) => {
    const current = Number.parseInt(newQuantity, 10);
    setNewQuantity(String(Math.max(0, (Number.isNaN(current) ? 0 : current) + delta)));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const errs = {};
    if (!targetId) errs.target = 'Choose a ticket tier or pricing window.';
    const qty = Number(newQuantity);
    if (newQuantity === '' || !Number.isInteger(qty)) {
      errs.newQuantity = 'Enter a whole number of 0 or more.';
    } else if (qty < 0) {
      errs.newQuantity = 'Quantity cannot be negative.';
    } else if (target && qty < target.sold) {
      errs.newQuantity = `New quantity cannot be less than already sold (${target.sold}).`;
    } else if (eventCapacity != null && qty > eventCapacity) {
      const over = qty - eventCapacity;
      errs.newQuantity = `Quantity exceeds event capacity by ${over} ticket${over === 1 ? '' : 's'}`;
    }
    if (reason.length > 500) errs.reason = 'Reason must be 500 characters or fewer.';
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;
    onSubmit?.({ tierIdOrWindowId: targetId, newQuantity: qty, reason: reason.trim() || undefined });
  };

  if (!targets.length) {
    return (
      <div>
        <p className="text-sm text-slate-600">
          This event has no ticket tiers with inventory yet, so there is nothing to adjust.
          Create a ticket tier first.
        </p>
        <div className="mt-6 flex justify-end">
          <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="space-y-4">
        <div>
          <label htmlFor="adjust-target" className="mb-1 block text-sm font-medium text-slate-700">Ticket tier / pricing window</label>
          <select id="adjust-target" value={targetId} onChange={(e) => selectTarget(e.target.value)} disabled={isLoading}
            aria-invalid={Boolean(errors.target)}
            className={`w-full rounded-lg border px-3 py-2 text-sm ${errors.target ? 'border-red-500' : 'border-slate-200'}`}>
            {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          {errors.target && <p role="alert" className="mt-1 text-xs text-red-600">{errors.target}</p>}
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Current</div>
            <div className="mt-1 font-bold text-slate-900">{target?.allocated ?? '—'}</div>
            <div className="text-xs text-slate-500">Sold: {target?.sold ?? 0}</div>
          </div>
          <div className="rounded-lg bg-indigo-50 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Proposed</div>
            <div className="mt-1 font-bold text-slate-900">{newQuantity === '' ? '—' : newQuantity}</div>
            {eventCapacity != null && <div className="text-xs text-slate-500">Event capacity: {eventCapacity}</div>}
          </div>
        </div>
        <div>
          <label htmlFor="adjust-quantity" className="mb-1 block text-sm font-medium text-slate-700">New allocated quantity</label>
          <div className="flex items-stretch gap-2">
            <button type="button" onClick={() => step(-1)} disabled={isLoading} aria-label="Decrease quantity"
              className="rounded-lg border border-slate-200 px-3 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">−</button>
            <input id="adjust-quantity" type="number" min="0" step="1" inputMode="numeric"
              value={newQuantity} disabled={isLoading}
              onChange={(e) => {
                setNewQuantity(e.target.value);
                setFieldErrors((prev) => ({ ...prev, newQuantity: undefined }));
                onFieldChange?.();
              }}
              aria-invalid={Boolean(errors.newQuantity)}
              className={`w-full rounded-lg border px-3 py-2 text-sm ${errors.newQuantity ? 'border-red-500' : 'border-slate-200'}`} />
            <button type="button" onClick={() => step(1)} disabled={isLoading} aria-label="Increase quantity"
              className="rounded-lg border border-slate-200 px-3 font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">+</button>
          </div>
          {errors.newQuantity && <p role="alert" className="mt-1 text-xs text-red-600">{errors.newQuantity}</p>}
        </div>
        <div>
          <label htmlFor="adjust-reason" className="mb-1 block text-sm font-medium text-slate-700">Reason (optional, recorded in the audit log)</label>
          <textarea id="adjust-reason" value={reason} maxLength={500} rows={2}
            onChange={(e) => setReason(e.target.value)} disabled={isLoading}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          {errors.reason && <p role="alert" className="mt-1 text-xs text-red-600">{errors.reason}</p>}
        </div>
        {submitError && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <p>{submitError}</p>
            <button type="submit" disabled={isLoading}
              className="mt-1 font-semibold underline disabled:opacity-50">
              Retry
            </button>
          </div>
        )}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={isLoading}
          className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
        <button type="submit"
            disabled={isLoading || (target?.allocated != null
              && Number(newQuantity) === target.allocated)}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50">
          {isLoading ? 'Saving…' : 'Save Adjustment'}
        </button>
      </div>
    </form>
  );
};

export default AdjustInventoryForm;
