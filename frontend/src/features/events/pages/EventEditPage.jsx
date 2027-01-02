import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useParams, useNavigate, useOutletContext } from 'react-router-dom';
import { api, showToast, showToastWithAction } from '../../../lib/api';
import { friendlyErrorMessage, errorStatus } from '../../../lib/friendlyError';
import { mapEventFormErrors } from '../utils/eventFormErrors';
import { validateEventTiers } from '../utils/tierValidation';
import { eventScheduleError, resolveEventEnd } from '../utils/eventScheduleValidation';
import { editableEventStatus, rawEventStatus } from '../utils/eventStatus';
import Skeleton from '../../../components/Skeleton';
import RichTextEditor from '../components/RichTextEditor.jsx';
import { useEventDetail, useEventForm } from '../hooks/useEventList';

/**
 * Event Edit Page — form for editing an existing event.
 * Identical to EventCreatePage but loads existing event via eventId from URL,
 * pre-fills all fields, shows preview of current banner, and handles Save/Archive.
 * Uses same card layout (Details, Venue, Tickets, Media) for consistency.
 */
const EventEditPage = () => {
  const navigate = useNavigate();
  const { eventId } = useParams();
  // Layout already fetched this event; reuse it instead of a second GET.
  const outletContext = useOutletContext();
  const layoutEvent = outletContext?.event;
  const populatedEventIdRef = useRef(null);
  const pendingSnapshotRef = useRef(null);
  const tiersRef = useRef(null);

  const [form, setForm] = useState({
    title: '',
    description: '',
    category: 'concert',
    startDate: '',
    endDate: '',
    startTime: '',
    endTime: '',
    venueName: '',
    venueAddress: '',
    capacity: '',
    bannerUrl: '',
    isPublic: true,
    // 'draft' | 'published', or '' for archived/cancelled/flagged events
    // whose status must not be rewritten by an unrelated edit.
    status: '',
  });
  const [rawStatus, setRawStatus] = useState('');

  const [tiers, setTiers] = useState([{ name: 'Regular', price: '', quantity: '' }]);
  tiersRef.current = tiers;
  const [bannerFile, setBannerFile] = useState(null);
  const [bannerPreview, setBannerPreview] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  const [deletedSoldTier, setDeletedSoldTier] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  // PRD 221: dirty/submission meta-state. Snapshot is set when the form
  // is populated (markSaved) and after a successful save.
  const formMeta = useEventForm({ form, tiers, bannerFileName: bannerFile?.name ?? null });
  const { isDirty: formIsDirty } = formMeta;

  const handleInputChange = useCallback((e) => {
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
    if (errors[name] || (errors.endDate && ['startDate', 'startTime', 'endDate', 'endTime'].includes(name))) {
      setErrors((p) => ({ ...p, [name]: undefined, endDate: undefined }));
    }
  }, [errors]);

  const addTier = useCallback(() => {
    if (tiers.length >= 10) {
      showToast('Limit reached', 'Maximum 10 tiers per event.', 'warning');
      return;
    }
    setTiers((prev) => [...prev, { name: '', price: '', quantity: '' }]);
  }, [tiers.length]);

  const removeTier = useCallback((idx) => {
    if (tiers.length <= 1) return;
    const tier = tiers[idx];
    const sold = tier?.sold_count ?? 0;
    // Same flow as the Ticketing tab: deleting a tier with sales needs an
    // explicit confirm here AND confirm_delete_sold_tiers on save, or the
    // backend sync rejects the whole update with a 422.
    const message = sold > 0
      ? `'${tier.name || 'This tier'}' has ${sold} ticket(s) already sold. Deleting it stops future sales; sold tickets stay valid. Delete anyway?`
      : 'Delete this tier? This cannot be undone.';
    if (!window.confirm(message)) return;
    if (sold > 0) setDeletedSoldTier(true);
    setTiers((prev) => prev.filter((_, i) => i !== idx));
  }, [tiers]);

  const updateTier = useCallback((idx, field, value) => {
    setTiers((prev) => prev.map((t, i) => (i === idx ? { ...t, [field]: value } : t)));
    const errorKey = { name: 'tierName', price: 'tierPrice', quantity: 'tierQuantity' }[field];
    if (errorKey) {
      setErrors((prev) => {
        if (!prev[`${errorKey}-${idx}`]) return prev;
        const next = { ...prev };
        delete next[`${errorKey}-${idx}`];
        return next;
      });
    }
  }, []);

  const validateForm = useCallback(() => {
    const n = {};
    if (!form.title.trim()) n.title = 'Event title is required';
    if (!form.startDate) n.startDate = 'Start date is required';
    if (!form.startTime) n.startTime = 'Start time is required';
    if (form.capacity === '' || form.capacity == null || Number(form.capacity) < 0) n.capacity = 'Capacity is required (0 or more)';
    // Step 326: explicit end must be after start (backend after:start_datetime).
    const scheduleError = eventScheduleError(form);
    if (scheduleError) n.endDate = scheduleError;
    // Price required > 0 (no free tiers); existing-tier quantity may be
    // blank (= keep current stock), new-tier quantity required > 0.
    Object.assign(n, validateEventTiers(tiers));
    setErrors(n);
    formMeta.setErrors(n);
    return Object.keys(n).length === 0;
  }, [form, tiers]);

  const handleSaveChanges = useCallback(async (e) => {
    e.preventDefault();
    if (!validateForm()) return;
    setSaveError(null);
    formMeta.setSubmissionState('saving');
    setSaving(true);
    try {
      await api.patch(`/organizer/events/${eventId}`, {
        title: form.title,
        description: form.description,
        category: form.category,
        startDate: form.startDate,
        startTime: form.startTime,
        ...resolveEventEnd(form),
        venueName: form.venueName,
        venueAddress: form.venueAddress,
        capacity: form.capacity ? Number(form.capacity) : null,
        isPublic: form.isPublic,
        // Only draft/published are writable; omit for other states.
        ...(form.status ? { status: form.status } : {}),
        confirm_delete_sold_tiers: deletedSoldTier,
        ticketTiers: tiers.map((t) => ({
          id: t.id || undefined,
          name: t.name,
          price: Number(t.price),
          // Blank quantity on an existing tier = keep current stock:
          // omit the key instead of sending 0 (zero stock / below sold).
          ...(t.quantity === '' || t.quantity == null
            ? {}
            : { quantity: Number(t.quantity) }),
        })),
      });
      // Upload banner if a new file was selected
      if (bannerFile) {
        const fd = new FormData();
        fd.append('banner', bannerFile);
        const postBanner = () => api.post(`/organizer/events/${eventId}/upload-banner`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' },
          // Free-tier backend wake + re-encode + DB store can exceed
          // the shared 30s client timeout; an aborted upload reads
          // as a failure even when the server would have saved it.
          timeout: 120_000,
        });
        try {
          // Bulk re-uploads can hit the banner throttle or the
          // virus-scan quota (429/503) after the first file:
          // wait out Retry-After and retry a few times instead
          // of failing every remaining banner. Retry-After is
          // CORS-exposed by the API; fall back to escalating
          // waits when a proxy strips it.
          for (let attempt = 0; ; attempt++) {
            try { await postBanner(); break; } catch (err) {
              const st = err?.response?.status;
              if ((st !== 429 && st !== 503) || attempt >= 4) throw err;
              const headerWait = Number(err.response.headers?.['retry-after']
                ?? err.response.data?.retry_after);
              const waitSec = Math.min(65, Math.max(5,
                headerWait || [20, 40, 60, 60][attempt]));
              showToast('Banner queued', `Rate limit hit — retrying in ${waitSec}s…`, 'warning');
              await new Promise((r) => setTimeout(r, waitSec * 1000));
            }
          }
          showToast('Banner updated', 'Event banner saved.', 'success');
        } catch (bannerErr) {
          const bStatus = bannerErr?.response?.status;
          const bMsg = bannerErr?.response?.data?.message || 'Banner upload failed';
          if (bStatus === 413) showToast('File too large', 'Maximum size is 5MB.', 'error');
          else if (bStatus === 422) showToast('Invalid banner', bMsg, 'error');
          else if (bStatus === 429) showToast('Banner upload rate-limited', 'Too many uploads this minute — wait a minute and save again.', 'warning');
          else showToast('Banner upload failed', 'Failed to upload banner. Please try again.', 'warning');
        }
      }
      formMeta.markSaved();
      showToast('Changes saved', 'Event updated successfully!', 'success');
      navigate('/organizer/events');
    } catch (err) {
      const { fieldErrors, message } = mapEventFormErrors(err);
      if (Object.keys(fieldErrors).length) setErrors((prev) => ({ ...prev, ...fieldErrors }));
      const status = errorStatus(err);
      if (status === 404) setError('Event no longer available');
      else if (status === 403) setError('Access Denied');
      else if (Object.keys(fieldErrors).length) {
        showToast('Save failed', message || 'Please fix the highlighted fields.', 'error');
      } else {
        const msg = friendlyErrorMessage(err, 'Failed to save event. Please try again.');
        setSaveError(msg);
        showToast('Save failed', msg, 'error');
      }
    } finally {
      setSaving(false);
    }
  }, [validateForm, form, tiers, bannerFile, eventId, navigate, deletedSoldTier, formMeta]);

  const handleArchive = useCallback(async ({ skipConfirm = false } = {}) => {
    if (!skipConfirm && !window.confirm('Archive this event? This will hide it from listings.')) return;
    setSaving(true);
    try {
      await api.delete(`/organizer/events/${eventId}`);
      showToast('Event archived', 'Event has been archived.', 'success');
      navigate('/organizer/events');
    } catch (err) {
      showToastWithAction('Archive failed',
        friendlyErrorMessage(err, 'Failed to archive event. Please try again.'),
        'error', 'Retry', () => { void handleArchive({ skipConfirm: true }); });
    } finally {
      setSaving(false);
    }
  }, [eventId, navigate]);

  const populateForm = useCallback((data) => {
    const splitDateTime = (value) => {
      if (!value) return { date: '', time: '' };
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return { date: '', time: '' };
      const pad = (n) => String(n).padStart(2, '0');
      return {
        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      };
    };
    const start = splitDateTime(data.start_datetime);
    const end = splitDateTime(data.end_datetime);
    const nextForm = {
      title: data.title || '',
      description: data.description || '',
      category: data.category || 'concert',
      startDate: data.start_date || data.startDate || start.date,
      endDate: data.end_date || data.endDate || end.date,
      startTime: data.start_time || data.startTime || start.time,
      endTime: data.end_time || data.endTime || end.time,
      venueName: data.venue_name || data.venueName || '',
      venueAddress: data.venue_address || data.venueAddress || '',
      capacity: data.capacity != null ? String(data.capacity) : '',
      bannerUrl: data.banner_image_url || data.banner_url || data.bannerUrl || '',
      isPublic: data.is_public ?? data.isPublic ?? true,
      status: editableEventStatus(data),
    };
    setForm(nextForm);
    setRawStatus(rawEventStatus(data));
    const apiTiers = data.ticket_tiers || data.ticketTiers || data.tiers;
    let nextTiers = tiersRef.current;
    if (Array.isArray(apiTiers) && apiTiers.length) {
      nextTiers = apiTiers.map((t) => ({
        id: t.id,
        name: t.name || '',
        price: t.price != null ? String(t.price) : '',
        quantity: t.quantity != null ? String(t.quantity) : t.available != null ? String(t.available) : '',
        sold_count: t.sold_count ?? 0,
      }));
      setTiers(nextTiers);
    }
    pendingSnapshotRef.current = { form: nextForm, tiers: nextTiers, bannerFileName: null };
  }, []);

  useEffect(() => {
    if (pendingSnapshotRef.current
      && JSON.stringify(pendingSnapshotRef.current.form) === JSON.stringify(form)) {
      formMeta.markSaved(pendingSnapshotRef.current);
      pendingSnapshotRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, tiers]);

  useEffect(() => {
    // Layout (OrganizerEventLayout) already loaded this event for the
    // header/tabs — populate from context, no duplicate request.
    if (layoutEvent && String(layoutEvent.id) === String(eventId)) {
      if (populatedEventIdRef.current === String(eventId)) {
        // Layout event object changed after first populate (e.g. the
        // layout Publish/Unpublish button): sync status only, never
        // overwrite unsaved form/tier edits.
        setForm((prev) => ({ ...prev, status: editableEventStatus(layoutEvent) }));
        setRawStatus(rawEventStatus(layoutEvent));
      } else {
        populatedEventIdRef.current = String(eventId);
        populateForm(layoutEvent);
      }
      setLoading(false);
      return undefined;
    }
    // Fallback handled by useEventDetail below (cached).
    return undefined;
  }, [eventId, layoutEvent, populateForm]);

  const detail = useEventDetail(eventId, { enabled: !layoutEvent });
  useEffect(() => {
    if (layoutEvent) return;
    if (detail.event) {
      if (!detail.event.id) { setError('Event no longer available'); setLoading(false); return; }
      if (populatedEventIdRef.current !== String(eventId)) {
        populatedEventIdRef.current = String(eventId);
        populateForm(detail.event);
      }
      setLoading(false);
    } else if (detail.error) {
      const status = errorStatus(detail.error);
      if (status === 404) setError('Event no longer available');
      else if (status === 403) setError('Access Denied');
      else setError(friendlyErrorMessage(detail.error, 'Failed to load event. Please try again.'));
      setLoading(false);
    }
  }, [detail.event, detail.error, eventId, layoutEvent, populateForm]);

  useEffect(() => {
    if (reloadKey > 0) void detail.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10">
        <div className="mx-auto max-w-3xl space-y-6">
          <Skeleton variant="card" count={1} />
          <Skeleton variant="card" count={1} />
          <Skeleton variant="card" count={1} />
        </div>
      </div>
    );
  }

  if (error) {
    const is404 = error.toLowerCase().includes('no longer available') || error.toLowerCase().includes('not found');
    const is403 = error.toLowerCase().includes('access denied');
    return (
      <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10">
        <div className="mx-auto max-w-xl text-center bg-white rounded-xl border border-[#E3E4E6] p-6 sm:p-10 shadow-sm">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#F7F8FA] border border-[#E3E4E6] text-[#4f46e5]">
            {is404 ? <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-7 w-7"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg> : <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-7 w-7"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></svg>}
          </div>
          <h2 className="text-2xl font-bold text-[#333333]">{is404 ? 'Event no longer available' : is403 ? 'Access Denied' : 'Unable to load event'}</h2>
          <p className="mt-2 text-sm text-[#999999]">{error}</p>
          <p className="mt-1 text-xs text-[#B3B3B3]">Event ID: {eventId}</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link to="/organizer/events" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5] focus-visible:ring-offset-2">← Back to Events</Link>
            {!is404 && !is403 && (
              <button type="button" onClick={() => { setError(null); setLoading(true); setReloadKey((k) => k + 1); }} className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">Retry</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10 pb-28">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6">
          <Link to="/organizer/events" className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-[#999999] hover:text-[#333333] mb-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
            ← Back to Events
          </Link>
          <h1 className="text-3xl font-bold text-[#333333] tracking-tight" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
            Editing: {form.title || 'Event'}
          </h1>
          <p className="mt-1 text-sm text-[#999999]">Update details for event #{eventId}</p>
          {formIsDirty && !saving && (
            <p className="mt-2 inline-flex items-center text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
              ● Unsaved changes
            </p>
          )}
        </div>

        <form onSubmit={handleSaveChanges} noValidate>
          {/* Basic Info */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1">Basic Information</h2>
            <p className="text-sm text-[#999999] mb-6">Editing core details</p>
            <div className="grid md:grid-cols-2 gap-4 [&>*]:min-w-0">
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-title">Event Title *</label>
                <input id="event-title" name="title" aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? 'event-title-error' : undefined} value={form.title} onChange={handleInputChange} disabled={saving} className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors.title ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} required />
                {errors.title && <p id="event-title-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.title}</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-category">Category</label>
                <select id="event-category" name="category" value={form.category} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20">
                  <option value="concert">Concert</option>
                  <option value="festival">Festival</option>
                  <option value="workshop">Workshop</option>
                  <option value="networking">Networking</option>
                  <option value="conference">Conference</option>
                </select>
              </div>
              <div className="flex items-center gap-2 pt-6">
                <label htmlFor="event-public" className="flex min-h-[44px] cursor-pointer items-center gap-2">
                <input id="event-public" type="checkbox" name="isPublic" checked={form.isPublic} onChange={handleInputChange} disabled={saving} className="h-4 w-4 rounded border-[#D1D2D4] text-[#4f46e5] focus:ring-[#4f46e5]" />
                <span className="text-sm font-medium text-[#333333]">Public Event</span></label>
              </div>
              <div>
                <label htmlFor="event-status" className="block text-sm font-medium text-[#333333] mb-1">Status</label>
                {form.status ? (
                  <>
                    <select id="event-status" name="status" value={form.status} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20">
                      <option value="draft">Draft — hidden from listings</option>
                      <option value="published">Published — visible &amp; on sale</option>
                    </select>
                    <p className="mt-1 text-xs text-[#999999]">
                      {form.status === 'draft'
                        ? 'This event is a draft. Switch to Published and save to publish it.'
                        : 'This event is published. Switch to Draft and save to unpublish it.'}
                    </p>
                  </>
                ) : (
                  <p className="py-2.5 text-sm text-[#999999] capitalize">{rawStatus || '—'} (not editable here)</p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-start-date">Start Date *</label>
                <input id="event-start-date" name="startDate" aria-invalid={Boolean(errors.startDate)} aria-describedby={errors.startDate ? 'event-start-date-error' : undefined} type="date" value={form.startDate} onChange={handleInputChange} disabled={saving} className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${errors.startDate ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                {errors.startDate && <p id="event-start-date-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.startDate}</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-start-time">Start Time</label>
                <input id="event-start-time" name="startTime" type="time" value={form.startTime} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5]" />
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-end-date">End Date</label>
                <input id="event-end-date" name="endDate" type="date" value={form.endDate} onChange={handleInputChange} disabled={saving} aria-invalid={Boolean(errors.endDate)} aria-describedby={errors.endDate ? 'event-end-date-error' : undefined} className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] ${errors.endDate ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                {errors.endDate && <p id="event-end-date-error" className="mt-1 text-xs text-[#dc2626]" role="alert">{errors.endDate}</p>}
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-end-time">End Time</label>
                <input id="event-end-time" name="endTime" type="time" value={form.endTime} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5]" />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-description">Description</label>
                <RichTextEditor
                  id="event-description"
                  value={form.description}
                  onChange={(html) => setForm((prev) => ({ ...prev, description: html }))}
                  disabled={saving}
                  placeholder="Describe your event..."
                  maxLength={5000}
                  error={errors.description}
                />
              </div>
            </div>
          </div>

          {/* Venue */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1">Venue</h2>
            <p className="text-sm text-[#999999] mb-6">Where will it take place?</p>
            <div className="grid md:grid-cols-2 gap-4 [&>*]:min-w-0">
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-venue-name">Venue Name</label>
                <input id="event-venue-name" name="venueName" value={form.venueName} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5]" />
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-capacity">Capacity *</label>
                <input id="event-capacity" name="capacity" aria-invalid={Boolean(errors.capacity)} aria-describedby={errors.capacity ? 'event-capacity-error' : undefined} type="number" min="0" required value={form.capacity} onChange={handleInputChange} disabled={saving} className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] ${errors.capacity ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                {errors.capacity && <p id="event-capacity-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.capacity}</p>}
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-venue-address">Venue Address</label>
                <input id="event-venue-address" name="venueAddress" value={form.venueAddress} onChange={handleInputChange} disabled={saving} className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5]" />
              </div>
            </div>
          </div>

          {/* Tickets */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-xl font-semibold text-[#333333]">Tickets</h2>
              <span className="text-xs font-medium text-[#999999] bg-[#F7F8FA] border border-[#E3E4E6] px-2 py-1 rounded-full">{tiers.length}/10</span>
            </div>
            <div className="space-y-3">
              {tiers.map((tier, i) => (
                <div key={i} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 bg-[#F7F8FA] rounded-lg border border-[#E3E4E6]">
                  <div className="md:col-span-5">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-name-${i}`}>Tier Name *</label>
                    <input id={`tier-name-${i}`} aria-invalid={Boolean(errors[`tierName-${i}`])} aria-describedby={errors[`tierName-${i}`] ? `tier-name-${i}-error` : undefined} value={tier.name} onChange={(e) => updateTier(i, 'name', e.target.value)} disabled={saving} placeholder="Regular, VIP" className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${errors[`tierName-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                    {errors[`tierName-${i}`] && <p id={`tier-name-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierName-${i}`]}</p>}
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-price-${i}`}>Price *</label>
                        <p className="text-xs text-[#999999] mb-1">Free tiers are not supported — price must be greater than 0.</p>
                    <input id={`tier-price-${i}`} aria-invalid={Boolean(errors[`tierPrice-${i}`])} aria-describedby={errors[`tierPrice-${i}`] ? `tier-price-${i}-error` : undefined} type="number" min="0.01" step="0.01" value={tier.price} onChange={(e) => updateTier(i, 'price', e.target.value)} disabled={saving} placeholder="25.00" className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] ${errors[`tierPrice-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                    {errors[`tierPrice-${i}`] && <p id={`tier-price-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierPrice-${i}`]}</p>}
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-quantity-${i}`}>Quantity{tier.id ? '' : ' *'}</label>
                    <input id={`tier-quantity-${i}`} aria-invalid={Boolean(errors[`tierQuantity-${i}`])} aria-describedby={errors[`tierQuantity-${i}`] ? `tier-quantity-${i}-error` : undefined} type="number" min="1" value={tier.quantity} onChange={(e) => updateTier(i, 'quantity', e.target.value)} disabled={saving} placeholder={tier.id ? 'Leave blank to keep current stock' : '100'} className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] ${errors[`tierQuantity-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`} />
                    {errors[`tierQuantity-${i}`] ? (
                      <p id={`tier-quantity-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierQuantity-${i}`]}</p>
                    ) : (
                      <p className="mt-1 text-xs text-[#999999]">
                        {tier.id ? 'Blank keeps current stock' : 'Initial stock'}
                        {(tier.sold_count ?? 0) > 0 ? ` • ${tier.sold_count} sold` : ''}
                      </p>
                    )}
                  </div>
                  <div className="md:col-span-1 flex items-end">
                    <button type="button" onClick={() => removeTier(i)} disabled={saving || tiers.length <= 1} className="w-full min-h-[44px] rounded-lg border border-[#E3E4E6] bg-white py-2 text-xs font-medium text-[#4f46e5] hover:bg-[#4f46e5] hover:text-white disabled:opacity-40">Remove</button>
                  </div>
                </div>
              ))}
            </div>
            <button type="button" onClick={addTier} disabled={saving} className="mt-4 inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg text-sm font-medium text-[#4f46e5] border border-[#4f46e5] hover:bg-[#4f46e5] hover:text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">+ Add Tier</button>
          </div>

          {/* Media */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1">Media</h2>
            {(bannerPreview || form.bannerUrl) ? (
              <div className="mb-4">
                <img src={bannerPreview || form.bannerUrl} alt={`${form.title} banner`} className="w-full rounded-lg h-48 object-cover border border-[#E3E4E6]" />
                <p className="mt-2 text-xs text-[#999999]">Current banner — upload a new file to replace it</p>
                {bannerFile && <p className="mt-1 text-xs text-[#dc2626]">New file selected: {bannerFile.name} (will upload on save)</p>}
              </div>
            ) : <p className="text-sm text-[#999999] mb-4">No banner yet — add one below</p>}
            <label className="flex min-h-[44px] flex-col items-center justify-center w-full border-2 border-dashed rounded-xl p-8 text-center hover:border-[#4f46e5] hover:bg-[#4f46e5]/5 cursor-pointer group focus-within:ring-2 focus-within:ring-[#4f46e5]">
              <span className="mb-2"><svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6 text-[#4f46e5]"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" /><circle cx="12" cy="13" r="3.5" /></svg></span>
              <span className="text-sm font-medium text-[#333333]">Click to upload banner</span>
              <span className="text-xs text-[#999999]">1200×628 JPG/PNG/GIF/WEBP, max 5MB</span>
              <input type="file" accept="image/jpeg,image/png,image/gif,image/webp" className="hidden" aria-label="Upload banner image" onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  if (f.size > 5 * 1024 * 1024) {
                    showToast('File too large', 'Maximum size is 5MB.', 'error');
                    e.target.value = '';
                    return;
                  }
                  // PRD 272: validate type client-side too (mirrors create page).
                  const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
                  if (!allowed.includes(f.type) && !['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(f.name.split('.').pop().toLowerCase())) {
                    showToast('Invalid file type', 'Only jpg, png, gif, webp allowed.', 'error');
                    e.target.value = '';
                    return;
                  }
                  setBannerFile(f);
                  const r = new FileReader();
                  r.onload = () => setBannerPreview(r.result);
                  r.readAsDataURL(f);
                }
              }} />
            </label>
          </div>

          {saveError && (
            <div role="alertdialog" aria-label="Save failed"
              className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <p>{saveError}</p>
              <button type="submit" disabled={saving}
                className="mt-2 inline-flex min-h-[44px] items-center font-semibold underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5] rounded">
                Retry
              </button>
            </div>
          )}

          {/* Sticky footer */}
          <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-[#E3E4E6] shadow-[0_-4px_12px_rgba(0,0,0,0.05)]">
            <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex gap-3">
              <Link to="/organizer/events" className="flex-1 min-w-0 inline-flex items-center justify-center min-h-[44px] px-4 py-3 rounded-lg text-sm font-semibold bg-white text-[#333333] border border-[#D1D2D4] hover:bg-[#F7F8FA] text-center">
                Cancel
              </Link>
              <button type="submit" disabled={saving} className="flex-1 min-w-0 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-3 rounded-lg text-sm font-semibold bg-[#4f46e5] text-white hover:bg-[#4338ca] disabled:opacity-50 shadow-sm">
                {saving ? <span className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> : null}
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
              <button type="button" onClick={handleArchive} disabled={saving} className="inline-flex items-center justify-center min-h-[44px] px-4 py-3 rounded-lg text-sm font-semibold text-[#4f46e5] border border-[#4f46e5] hover:bg-[#4f46e5] hover:text-white disabled:opacity-50">
                Archive
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EventEditPage;
