import React, { useEffect, useRef, useState } from 'react';

let keyCounter = 0;
const nextKey = () => `tier-${++keyCounter}`;

const toLocalInput = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 16);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const normalizeTier = (t = {}) => ({
  ...t,
  _key: t._key || nextKey(),
  id: t.id ?? null,
  name: t.name || '',
  price: t.price != null ? String(t.price) : '',
  quantity: t.quantity != null ? String(t.quantity) : '',
  sales_start_date: toLocalInput(t.sales_start_date),
  sales_end_date: toLocalInput(t.sales_end_date),
  benefits_description: t.benefits_description || t.description || '',
  tier_image_url: t.tier_image_url || '',
  early_bird_price: t.early_bird_price != null ? String(t.early_bird_price) : '',
  early_bird_end_date: toLocalInput(t.early_bird_end_date),
  max_per_customer: t.max_per_customer != null ? String(t.max_per_customer) : '',
});

/** Validate one tier; returns {field: message}. Free tiers are unsupported. */
export function validateTicketTier(tier) {
  const errors = {};
  if (!tier.name?.trim()) errors.name = 'Tier name is required';
  const price = Number(tier.price);
  if (tier.price === '' || tier.price == null || Number.isNaN(price)) errors.price = 'Price is required';
  else if (price <= 0) errors.price = 'Price must be greater than 0 — free tiers are not supported';
  const quantity = Number(tier.quantity);
  if (tier.quantity === '' || tier.quantity == null || Number.isNaN(quantity)) errors.quantity = 'Quantity is required';
  else if (!Number.isInteger(quantity) || quantity <= 0) errors.quantity = 'Quantity must be a whole number greater than 0';
  if (tier.sales_start_date && tier.sales_end_date &&
      !(new Date(tier.sales_start_date) < new Date(tier.sales_end_date))) {
    errors.sales_end_date = 'Sales end must be after sales start';
  }
  if (tier.early_bird_price !== '' && tier.early_bird_price != null) {
    const eb = Number(tier.early_bird_price);
    if (Number.isNaN(eb) || eb <= 0) errors.early_bird_price = 'Early bird price must be greater than 0';
    else if (!errors.price && eb >= price) errors.early_bird_price = 'Early bird price must be less than the regular price';
    if (!tier.early_bird_end_date) errors.early_bird_end_date = 'Early bird end date is required when an early bird price is set';
  }
  if (tier.max_per_customer !== '' && tier.max_per_customer != null) {
    const max = Number(tier.max_per_customer);
    if (!Number.isInteger(max) || max <= 0) errors.max_per_customer = 'Max per customer must be a whole number greater than 0';
  }
  return errors;
}

const FIELDS = [
  ['name', 'Tier name', 'text', true],
  ['price', 'Price', 'number', true],
  ['quantity', 'Quantity', 'number', true],
  ['sales_start_date', 'Sales start', 'datetime-local', false],
  ['sales_end_date', 'Sales end', 'datetime-local', false],
];
const SINGLE_EXTRA_FIELDS = [
  ['early_bird_price', 'Early bird price', 'number', false],
  ['early_bird_end_date', 'Early bird end', 'datetime-local', false],
  ['max_per_customer', 'Max per customer', 'number', false],
  ['tier_image_url', 'Tier image URL', 'url', false],
];

function TierFields({ tier, index, disabled, errors, onUpdate, onBlurField, extraFields }) {
  const errFor = (field) =>
    errors?.[field] ||
    errors?.[`tiers.${index}.${field}`] ||
    errors?.[{ name: 'tierName', price: 'tierPrice', quantity: 'tierQuantity' }[field] + `-${index}`];
  const renderField = ([field, label, type, required]) => {
    const id = `tier-${index}-${field}`;
    const error = errFor(field);
    return (
      <div key={field} className="ticket-tier-form__field">
        <label htmlFor={id}>{label}{required ? ' *' : ''}</label>
        <input id={id} name={field} type={type}
          min={type === 'number' ? '0' : undefined}
          step={field === 'price' || field === 'early_bird_price' ? '0.01' : type === 'number' ? '1' : undefined}
          value={tier[field] ?? ''} disabled={disabled}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onUpdate(index, field, e.target.value)}
          onBlur={() => onBlurField?.(index, field)} />
        {error && <p id={`${id}-error`} role="alert" className="ticket-tier-form__error">{error}</p>}
      </div>
    );
  };
  return (
    <>
      {FIELDS.map(renderField)}
      {extraFields && SINGLE_EXTRA_FIELDS.map(renderField)}
      {extraFields && (
        <div className="ticket-tier-form__field">
          <label htmlFor={`tier-${index}-benefits`}>Benefits description</label>
          <textarea id={`tier-${index}-benefits`} name="benefits_description"
            value={tier.benefits_description ?? ''} disabled={disabled}
            onChange={(e) => onUpdate(index, 'benefits_description', e.target.value)} />
        </div>
      )}
    </>
  );
}

/**
 * Ticket tier form, two modes:
 * - List mode (event create/edit): `tiers` + `onChange` — add/remove up to
 *   10 tiers, each with name/price/quantity/sales window. External tier
 *   changes (edit data loading async) re-sync instead of going stale.
 * - Single mode (ticketing): `tier` + `onSave`/`onCancel` — full field set
 *   incl. early bird, benefits, image, max-per-customer, validated on save.
 */
const TicketTierForm = (props) => {
  const single = props.onSave !== undefined || props.tier !== undefined;
  const { disabled = false, saving = false } = props;
  const [internalTiers, setInternalTiers] = useState(() =>
    single
      ? [normalizeTier(props.tier || {})]
      : (props.tiers?.length ? props.tiers.map(normalizeTier) : [normalizeTier({ name: 'Regular' })]));
  const [touchedErrors, setTouchedErrors] = useState({});
  const lastEmittedRef = useRef(null);

  // Re-sync when the parent supplies genuinely new tiers (async edit load),
  // but not for the echo of our own onChange.
  useEffect(() => {
    if (single || !props.tiers) return;
    const incoming = JSON.stringify(props.tiers.map((t) => [t.id, t.name, t.price, t.quantity]));
    if (incoming !== lastEmittedRef.current && props.tiers.length) {
      setInternalTiers((prev) => {
        const current = JSON.stringify(prev.map((t) => [t.id, t.name, t.price === '' ? '' : Number(t.price), t.quantity === '' ? '' : Number(t.quantity)]));
        return incoming === current ? prev : props.tiers.map(normalizeTier);
      });
    }
  }, [props.tiers, single]);

  const emit = (updated) => {
    setInternalTiers(updated);
    lastEmittedRef.current = JSON.stringify(updated.map((t) => [t.id, t.name, t.price === '' ? '' : Number(t.price), t.quantity === '' ? '' : Number(t.quantity)]));
    props.onChange?.(updated);
  };
  const handleUpdate = (index, field, value) => {
    emit(internalTiers.map((t, i) => (i === index ? { ...t, [field]: value } : t)));
    setTouchedErrors((prev) => ({ ...prev, [`${index}.${field}`]: undefined }));
  };
  const handleBlurField = (index, field) => {
    const message = validateTicketTier(internalTiers[index])[field];
    setTouchedErrors((prev) => ({ ...prev, [`${index}.${field}`]: message }));
  };
  const mergedErrors = (index) => {
    const out = { ...(props.errors || {}) };
    Object.entries(touchedErrors).forEach(([key, message]) => {
      const [i, field] = key.split('.');
      if (Number(i) === index && message) out[field] = message;
    });
    return out;
  };

  if (single) {
    const tier = internalTiers[0];
    const handleSave = (e) => {
      e.preventDefault();
      const errors = validateTicketTier(tier);
      setTouchedErrors(Object.fromEntries(Object.entries(errors).map(([f, m]) => [`0.${f}`, m])));
      if (Object.keys(errors).length) return;
      props.onSave?.({
        ...tier,
        price: Number(tier.price),
        quantity: Number(tier.quantity),
        early_bird_price: tier.early_bird_price === '' ? null : Number(tier.early_bird_price),
        max_per_customer: tier.max_per_customer === '' ? null : Number(tier.max_per_customer),
        sales_start_date: tier.sales_start_date || null,
        sales_end_date: tier.sales_end_date || null,
        early_bird_end_date: tier.early_bird_end_date || null,
      });
    };
    return (
      <form className="ticket-tier-form ticket-tier-form--single" onSubmit={handleSave} noValidate>
        <TierFields tier={tier} index={0} disabled={disabled || saving}
          errors={mergedErrors(0)} onUpdate={handleUpdate} onBlurField={handleBlurField} extraFields />
        <div className="ticket-tier-form__actions">
          <button type="submit" disabled={disabled || saving} aria-busy={saving || undefined}>
            {saving ? 'Saving...' : 'Save Tier'}
          </button>
          {props.onCancel && (
            <button type="button" onClick={props.onCancel} disabled={disabled || saving}>Cancel</button>
          )}
          {props.onRemove && tier.id != null && (
            <button type="button" onClick={() => props.onRemove(tier)} disabled={disabled || saving}>Remove Tier</button>
          )}
        </div>
      </form>
    );
  }

  const handleRemove = (index) => {
    if (internalTiers.length <= 1) return;
    emit(internalTiers.filter((_, i) => i !== index));
    props.onRemove?.(index);
  };
  const handleAdd = () => {
    if (internalTiers.length >= 10) return;
    emit([...internalTiers, normalizeTier({})]);
    props.onAdd?.();
  };
  return (
    <div className="ticket-tier-form">
      <div className="ticket-tier-form__header">
        <div>
          <h3 className="ticket-tier-form__title">Ticket Tiers</h3>
          <p className="ticket-tier-form__subtitle">Add ticket tiers with different prices and quantities.</p>
        </div>
        <span className="ticket-tier-form__count">{internalTiers.length}/10</span>
      </div>
      <div className="ticket-tier-form__list">
        {internalTiers.map((tier, i) => (
          <fieldset key={tier._key} className="ticket-tier-form__tier">
            <legend>Tier {i + 1}{tier.name ? `: ${tier.name}` : ''}</legend>
            <TierFields tier={tier} index={i} disabled={disabled}
              errors={mergedErrors(i)} onUpdate={handleUpdate} onBlurField={handleBlurField} />
            <button type="button" onClick={() => handleRemove(i)}
              disabled={disabled || internalTiers.length <= 1}
              aria-label={`Remove tier ${i + 1}${tier.name ? ` (${tier.name})` : ''}`}>
              Remove Tier
            </button>
          </fieldset>
        ))}
      </div>
      <button type="button" onClick={handleAdd}
        disabled={disabled || internalTiers.length >= 10} className="ticket-tier-form__add">
        + Add Tier
      </button>
      {internalTiers.length >= 10 && <p role="status">Maximum 10 tiers per event.</p>}
    </div>
  );
};
export default TicketTierForm;
