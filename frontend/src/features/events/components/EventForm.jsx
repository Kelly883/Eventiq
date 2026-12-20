import React, { useRef, useState } from 'react';
import TicketTierForm from './TicketTierForm.jsx';
import BannerUpload from './BannerUpload.jsx';
import RichTextEditor from './RichTextEditor.jsx';

const CATEGORIES = ['concert', 'summit', 'workshop', 'conference', 'festival', 'sports', 'other'];
const EMPTY_FORM = {
  title: '', description: '', category: 'concert', startDate: '', startTime: '',
  endDate: '', endTime: '', venueName: '', venueAddress: '', capacity: '', isPublic: true,
};
const fromInitialData = (d) => {
  if (!d) return { ...EMPTY_FORM };
  const [startDate = '', startTimeRaw = ''] = String(d.start_datetime || d.startDate || '').split('T');
  const [endDate = '', endTimeRaw = ''] = String(d.end_datetime || d.endDate || '').split('T');
  return {
    title: d.title || '', description: d.description || '', category: d.category || 'concert',
    startDate, startTime: (d.startTime || startTimeRaw).slice(0, 5),
    endDate, endTime: (d.endTime || endTimeRaw).slice(0, 5),
    venueName: d.venue_name || d.venueName || '', venueAddress: d.venue_address || d.venueAddress || '',
    capacity: d.capacity ?? '', isPublic: d.is_public ?? d.isPublic ?? true,
  };
};

function Field({ id, label, error, children }) {
  return (
    <div className="event-form__field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <p id={`${id}-error`} role="alert" className="event-form__error">{error}</p>}
    </div>
  );
}

/**
 * Shared create/edit event form: Details / Venue / Tickets / Media cards,
 * inline errors, sticky footer (Save as Draft + Publish Event, or Save
 * Changes in edit mode), whole form disabled with a spinner on the clicked
 * button while saving.
 *
 * Controlled when `form` is supplied (onFieldChange(name, value, event));
 * otherwise manages its own state seeded from `initialData`. onSubmit is
 * called as onSubmit(event, { status, form, tiers, bannerFile }) where
 * status is 'draft' | 'published'. Rendering `children` keeps the legacy
 * shell behaviour for callers that compose their own fields.
 */
const EventForm = ({
  form: controlledForm, tiers: controlledTiers, bannerFile, bannerPreview,
  errors = {}, saving = false, savingAction, isEditMode = false, initialData = null,
  onFieldChange, onBlur, onTierChange, onTiersChange, onTierRemove, onTierAdd,
  onBannerChange, onBannerRemove, onSubmit, onSaveDraft, submitLabel, children,
  uploadProgress, isUploadingBanner,
}) => {
  const [internalForm, setInternalForm] = useState(() => fromInitialData(initialData));
  const [internalTiers, setInternalTiers] = useState(
    () => initialData?.ticket_tiers || initialData?.ticketTiers || [{ name: 'Regular', price: '', quantity: '' }]);
  const [internalBanner, setInternalBanner] = useState({ file: null, preview: initialData?.banner_image_url || '' });
  const intentRef = useRef(isEditMode ? 'published' : 'draft');

  if (children) {
    return <form onSubmit={onSubmit} noValidate>{children}</form>;
  }

  const form = controlledForm || internalForm;
  const tiers = controlledTiers || internalTiers;
  const preview = bannerPreview !== undefined ? bannerPreview : internalBanner.preview;
  const isSaving = !!saving;
  const activeAction = savingAction || (isSaving ? intentRef.current : null);

  const setField = (name, value, event) => {
    if (!controlledForm) setInternalForm((prev) => ({ ...prev, [name]: value }));
    onFieldChange?.(name, value, event);
  };
  const inputProps = (name) => ({
    id: `event-${name}`, name, value: form[name] ?? '', disabled: isSaving,
    'aria-invalid': !!errors[name] || undefined,
    'aria-describedby': errors[name] ? `event-${name}-error` : undefined,
    onChange: (e) => setField(name, e.target.type === 'checkbox' ? e.target.checked : e.target.value, e),
    onBlur: (e) => onBlur?.(e),
  });
  const handleTiers = (updated) => {
    if (!controlledTiers) setInternalTiers(updated);
    (onTiersChange || onTierChange)?.(updated);
  };
  const handleBanner = (file, url) => {
    if (bannerPreview === undefined) setInternalBanner({ file, preview: url });
    if (file) onBannerChange?.(file, url); else onBannerRemove?.();
  };
  const handleSubmit = (e) => {
    e.preventDefault();
    const status = intentRef.current;
    const payload = { status, form, tiers, bannerFile: bannerFile ?? internalBanner.file };
    if (status === 'draft' && onSaveDraft) onSaveDraft(e, payload);
    else onSubmit?.(e, payload);
  };
  const spinner = (action) => (activeAction === action ? <span aria-hidden="true"> ⏳</span> : null);

  return (
    <form onSubmit={handleSubmit} noValidate className="event-form">
      <fieldset disabled={isSaving} className="event-form__sections">
        <section className="event-form__card" aria-labelledby="event-form-details">
          <h2 id="event-form-details">Details</h2>
          <Field id="event-title" label="Event title *" error={errors.title}>
            <input type="text" {...inputProps('title')} autoComplete="off" />
          </Field>
          <Field id="event-description" label="Description" error={errors.description}>
            <RichTextEditor id="event-description" value={form.description || ''}
              disabled={isSaving} error={errors.description}
              onChange={(html) => setField('description', html)} />
          </Field>
          <Field id="event-category" label="Category" error={errors.category}>
            <select {...inputProps('category')}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}
            </select>
          </Field>
          <div className="event-form__row">
            <Field id="event-startDate" label="Start date *" error={errors.startDate}>
              <input type="date" {...inputProps('startDate')} />
            </Field>
            <Field id="event-startTime" label="Start time *" error={errors.startTime}>
              <input type="time" {...inputProps('startTime')} />
            </Field>
            <Field id="event-endDate" label="End date" error={errors.endDate}>
              <input type="date" {...inputProps('endDate')} min={form.startDate || undefined} />
            </Field>
            <Field id="event-endTime" label="End time" error={errors.endTime}>
              <input type="time" {...inputProps('endTime')} />
            </Field>
          </div>
          <Field id="event-capacity" label="Capacity *" error={errors.capacity}>
            <input type="number" min="0" step="1" {...inputProps('capacity')} />
          </Field>
          <label className="event-form__checkbox">
            <input type="checkbox" name="isPublic" checked={!!form.isPublic} disabled={isSaving}
              onChange={(e) => setField('isPublic', e.target.checked, e)} />
            Public event (listed in discovery)
          </label>
        </section>

        <section className="event-form__card" aria-labelledby="event-form-venue">
          <h2 id="event-form-venue">Venue</h2>
          <Field id="event-venueName" label="Venue name" error={errors.venueName}>
            <input type="text" {...inputProps('venueName')} />
          </Field>
          <Field id="event-venueAddress" label="Venue address" error={errors.venueAddress}>
            <input type="text" {...inputProps('venueAddress')} />
          </Field>
        </section>

        <section className="event-form__card" aria-labelledby="event-form-tickets">
          <h2 id="event-form-tickets">Tickets</h2>
          <TicketTierForm tiers={tiers} onChange={handleTiers} disabled={isSaving}
            errors={errors} onRemove={onTierRemove} onAdd={onTierAdd} />
        </section>

        <section className="event-form__card" aria-labelledby="event-form-media">
          <h2 id="event-form-media">Media</h2>
          <BannerUpload value={preview} onChange={handleBanner} disabled={isSaving}
            error={errors.banner} uploadProgress={uploadProgress} isUploading={isUploadingBanner} />
        </section>
      </fieldset>

      <div className="event-form__footer" style={{ position: 'sticky', bottom: 0 }}>
        {isEditMode ? (
          <button type="submit" disabled={isSaving} aria-busy={isSaving || undefined}
            onClick={() => { intentRef.current = 'published'; }}>
            {isSaving ? 'Saving...' : (submitLabel || 'Save Changes')}{spinner('published')}
          </button>
        ) : (
          <>
            <button type="submit" disabled={isSaving} aria-busy={activeAction === 'draft' || undefined}
              onClick={() => { intentRef.current = 'draft'; }}>
              {activeAction === 'draft' ? 'Saving draft...' : 'Save as Draft'}{spinner('draft')}
            </button>
            <button type="submit" disabled={isSaving} aria-busy={activeAction === 'published' || undefined}
              onClick={() => { intentRef.current = 'published'; }}>
              {activeAction === 'published' ? 'Publishing...' : (submitLabel || 'Publish Event')}{spinner('published')}
            </button>
          </>
        )}
      </div>
    </form>
  );
};
export default EventForm;
