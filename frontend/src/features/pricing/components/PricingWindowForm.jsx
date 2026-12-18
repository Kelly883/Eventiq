import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatPrice } from '../utils';

const inputClass = (hasError) =>
  `w-full rounded-lg border bg-white py-2 px-3 text-sm focus:outline-none focus:border-[#FF6B6B] ${
    hasError ? 'border-[#FF6B6B]' : 'border-[#D1D2D4]'
  }`;

function FieldError({ id, message }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-[#D94545]">
      {message}
    </p>
  );
}

/**
 * Create/edit form for a pricing window. Datetimes are `datetime-local`
 * (organizer's local wall time); conversion to ISO 8601 with offset
 * happens in buildWindowPayload on submit. Field errors (client-side or
 * mapped from a Laravel 422) render under each input.
 */
const PricingWindowForm = ({
  initial,
  tiers = [],
  fieldErrors = {},
  saving = false,
  submitLabel = 'Create Window',
  onSubmit,
  onCancel,
  onDirtyChange,
}) => {
  const [form, setForm] = useState(initial);
  const initialRef = useRef(initial);

  const isDirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(initialRef.current),
    [form],
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Unmounting (cancel/save) clears the dirty flag for the route blocker.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const set = (field) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit(form);
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="border border-[#E3E4E6] rounded-xl p-6 bg-white shadow-sm space-y-4"
    >
      <h3 className="text-sm font-semibold text-[#333333]">
        {submitLabel === 'Create Window' ? 'New Pricing Window' : 'Edit Pricing Window'}
      </h3>
      <div className="grid md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <label htmlFor="pricing-window-name" className="block text-xs font-medium text-[#333333] mb-1">
            Window Name *
          </label>
          <input
            id="pricing-window-name"
            value={form.window_name}
            onChange={set('window_name')}
            placeholder="Early Bird"
            className={inputClass(fieldErrors.window_name)}
            aria-invalid={!!fieldErrors.window_name}
            aria-describedby={fieldErrors.window_name ? 'pricing-window-name-error' : undefined}
          />
          <FieldError id="pricing-window-name-error" message={fieldErrors.window_name} />
        </div>
        <div>
          <label htmlFor="pricing-window-tier" className="block text-xs font-medium text-[#333333] mb-1">
            Ticket Tier *
          </label>
          <select
            id="pricing-window-tier"
            value={form.ticket_category_id}
            onChange={set('ticket_category_id')}
            className={inputClass(fieldErrors.ticket_category_id)}
            aria-invalid={!!fieldErrors.ticket_category_id}
            aria-describedby={fieldErrors.ticket_category_id ? 'pricing-window-tier-error' : undefined}
          >
            <option value="">Select tier</option>
            {tiers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} — {formatPrice(t.price, t.currency || 'NGN')}
              </option>
            ))}
          </select>
          <FieldError id="pricing-window-tier-error" message={fieldErrors.ticket_category_id} />
        </div>
        <div>
          <label htmlFor="pricing-window-price" className="block text-xs font-medium text-[#333333] mb-1">
            Price (NGN) *
          </label>
          <input
            id="pricing-window-price"
            type="number"
            step="0.01"
            min="0.01"
            value={form.price}
            onChange={set('price')}
            placeholder="1999"
            className={inputClass(fieldErrors.price)}
            aria-invalid={!!fieldErrors.price}
            aria-describedby={fieldErrors.price ? 'pricing-window-price-error' : undefined}
          />
          <FieldError id="pricing-window-price-error" message={fieldErrors.price} />
        </div>
        <div>
          <label htmlFor="pricing-window-start" className="block text-xs font-medium text-[#333333] mb-1">
            Start *
          </label>
          <input
            id="pricing-window-start"
            type="datetime-local"
            value={form.start_date_time}
            onChange={set('start_date_time')}
            className={inputClass(fieldErrors.start_date_time)}
            aria-invalid={!!fieldErrors.start_date_time}
            aria-describedby={fieldErrors.start_date_time ? 'pricing-window-start-error' : undefined}
          />
          <FieldError id="pricing-window-start-error" message={fieldErrors.start_date_time} />
        </div>
        <div>
          <label htmlFor="pricing-window-end" className="block text-xs font-medium text-[#333333] mb-1">
            End *
          </label>
          <input
            id="pricing-window-end"
            type="datetime-local"
            value={form.end_date_time}
            onChange={set('end_date_time')}
            className={inputClass(fieldErrors.end_date_time)}
            aria-invalid={!!fieldErrors.end_date_time}
            aria-describedby={fieldErrors.end_date_time ? 'pricing-window-end-error' : undefined}
          />
          <FieldError id="pricing-window-end-error" message={fieldErrors.end_date_time} />
        </div>
        <div>
          <label htmlFor="pricing-window-quantity" className="block text-xs font-medium text-[#333333] mb-1">
            Quantity Limit
          </label>
          <input
            id="pricing-window-quantity"
            type="number"
            min="1"
            step="1"
            value={form.quantity_limit}
            onChange={set('quantity_limit')}
            placeholder="Optional"
            className={inputClass(fieldErrors.quantity_limit)}
            aria-invalid={!!fieldErrors.quantity_limit}
            aria-describedby={fieldErrors.quantity_limit ? 'pricing-window-quantity-error' : undefined}
          />
          <FieldError id="pricing-window-quantity-error" message={fieldErrors.quantity_limit} />
        </div>
        <div>
          <label htmlFor="pricing-window-priority" className="block text-xs font-medium text-[#333333] mb-1">
            Priority
          </label>
          <input
            id="pricing-window-priority"
            type="number"
            min="0"
            step="1"
            value={form.priority}
            onChange={set('priority')}
            placeholder="Higher wins when windows overlap"
            className={inputClass(fieldErrors.priority)}
            aria-invalid={!!fieldErrors.priority}
            aria-describedby={fieldErrors.priority ? 'pricing-window-priority-error' : undefined}
          />
          <FieldError id="pricing-window-priority-error" message={fieldErrors.priority} />
        </div>
        <div className="flex items-center gap-2 pt-6">
          <input
            id="pricing-window-active"
            type="checkbox"
            checked={!!form.is_active}
            onChange={set('is_active')}
            className="h-4 w-4 rounded border-[#D1D2D4] text-[#FF6B6B] focus:ring-[#FF6B6B]"
          />
          <label htmlFor="pricing-window-active" className="text-sm text-[#333333]">
            Active
          </label>
        </div>
      </div>
      <p className="text-xs text-[#999999]">
        Times are in your local timezone. An active window inside its dates overrides the
        early-bird and base tier prices at checkout.
      </p>
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={saving}
          className="flex-1 inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545] disabled:opacity-50"
        >
          {saving ? 'Saving...' : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium hover:bg-[#F7F8FA] disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </form>
  );
};

export default PricingWindowForm;
