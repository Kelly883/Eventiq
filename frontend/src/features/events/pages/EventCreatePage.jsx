import React, { useState, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, showToast, showToastWithAction } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { mapEventFormErrors } from '../utils/eventFormErrors';
import { validateEventTiers } from '../utils/tierValidation';
import { eventScheduleError, resolveEventEnd } from '../utils/eventScheduleValidation';
import RichTextEditor from '../components/RichTextEditor.jsx';

/**
 * Event Create Page — comprehensive form for creating a new event.
 * Broken into logical sections (Details, Venue, Tickets, Media) using cards (design-system.md).
 * Features dynamic ticket tiers, banner upload, Save Draft and Publish actions,
 * real-time validation on blur, sticky footer, and redirect on success.
 */
const EventCreatePage = () => {
  const navigate = useNavigate();
  const fileInputRef = useRef(null);

  const [form, setForm] = useState({
    title: '',
    description: '',
    category: 'concert',
    startDate: '',
    startTime: '',
    endDate: '',
    endTime: '',
    venueName: '',
    venueAddress: '',
    capacity: '',
    isPublic: true,
  });

  const [tiers, setTiers] = useState([
    { name: 'Regular', price: '', quantity: '' },
  ]);

  const [bannerFile, setBannerFile] = useState(null);
  const [bannerPreview, setBannerPreview] = useState('');
  const [errors, setErrors] = useState({});
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [saveError, setSaveError] = useState(null); // {message, kind: 'draft'|'publish'}

  const handleInputChange = useCallback((e) => {
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
    if (errors[name] || (errors.endDate && ['startDate', 'startTime', 'endDate', 'endTime'].includes(name))) {
      setErrors((prev) => ({ ...prev, [name]: undefined, endDate: undefined }));
    }
  }, [errors]);

  const validateField = useCallback((name, value) => {
    let msg;
    if (name === 'title' && !value.trim()) msg = 'Event title is required';
    if (name === 'startDate' && !value) msg = 'Start date is required';
    if (name === 'capacity' && (value === '' || value == null || Number(value) < 0)) msg = 'Capacity is required (0 or more)';
    return msg;
  }, []);

  const handleBlur = useCallback((e) => {
    const { name, value } = e.target;
    const msg = validateField(name, value);
    if (msg) setErrors((prev) => ({ ...prev, [name]: msg }));
  }, [validateField]);

  const addTier = useCallback(() => {
    if (tiers.length >= 10) {
      showToast('Limit reached', 'Maximum 10 tiers per event.', 'warning');
      return;
    }
    setTiers((prev) => [...prev, { name: '', price: '', quantity: '' }]);
  }, [tiers.length]);

  const removeTier = useCallback((index) => {
    if (tiers.length <= 1) return;
    setTiers((prev) => prev.filter((_, i) => i !== index));
  }, [tiers.length]);

  const updateTier = useCallback((index, field, value) => {
    setTiers((prev) => prev.map((t, i) => (i === index ? { ...t, [field]: value } : t)));
    const errorKey = { name: 'tierName', price: 'tierPrice', quantity: 'tierQuantity' }[field];
    if (errorKey) {
      setErrors((prev) => {
        if (!prev[`${errorKey}-${index}`]) return prev;
        const next = { ...prev };
        delete next[`${errorKey}-${index}`];
        return next;
      });
    }
  }, []);

  const handleBannerChange = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('File too large', 'Maximum size is 5MB.', 'error');
      e.target.value = '';
      return;
    }
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowed.includes(file.type) && !['jpg','jpeg','png','gif','webp'].includes(file.name.split('.').pop().toLowerCase())) {
      showToast('Invalid file type', 'Only jpg, png, gif, webp allowed.', 'error');
      e.target.value = '';
      return;
    }
    setBannerFile(file);
    const reader = new FileReader();
    reader.onload = () => setBannerPreview(reader.result);
    reader.readAsDataURL(file);
  }, []);

  const validateForm = useCallback(() => {
    const newErrors = {};
    if (!form.title.trim()) newErrors.title = 'Event title is required';
    if (!form.startDate) newErrors.startDate = 'Start date is required';
    if (!form.startTime) newErrors.startTime = 'Start time is required';
    if (form.capacity === '' || form.capacity == null || Number(form.capacity) < 0) newErrors.capacity = 'Capacity is required (0 or more)';
    // Step 326: explicit end must be after start (backend after:start_datetime).
    const scheduleError = eventScheduleError(form);
    if (scheduleError) newErrors.endDate = scheduleError;
    // Price/quantity are required and must be > 0: blank must not coerce
    // to a free (price 0) or zero-stock tier. See tierValidation.js.
    Object.assign(newErrors, validateEventTiers(tiers));
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [form, tiers]);

  const buildPayload = useCallback((status) => ({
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
    status,
    ticketTiers: tiers.map((t) => ({
      name: t.name,
      price: Number(t.price),
      quantity: Number(t.quantity),
    })),
  }), [form, tiers]);

  const uploadBannerForEvent = useCallback(async (eventId) => {
    if (!bannerFile || !eventId) return;
    const fd = new FormData();
    fd.append('banner', bannerFile);
    const postBanner = () => api.post(`/organizer/events/${eventId}/upload-banner`, fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // See EventEditPage: banner uploads outlast the 30s default
      // on a cold free-tier backend.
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
      showToast('Banner uploaded', 'Event banner saved.', 'success');
    } catch (err) {
      const status = err?.response?.status;
      const msg = err?.response?.data?.message || err?.response?.data?.errors?.banner?.[0] || 'Banner upload failed';
      if (status === 413) {
        showToast('File too large', 'Maximum size is 5MB.', 'error');
      } else if (status === 422) {
        showToast('Invalid banner', msg, 'error');
      } else {
        showToastWithAction('Banner upload failed',
          'Failed to upload banner. Please try again.', 'warning', 'Retry',
          () => { void uploadBannerForEvent(eventId); });
      }
      // Do not block navigation — event is already created
    }
  }, [bannerFile]);

  const handleSaveDraft = useCallback(async (e) => {
    e.preventDefault();
    if (!validateForm()) return;
    setSaveError(null);
    setSavingDraft(true);
    try {
      const payload = buildPayload('draft');
      const res = await api.post('/organizer/events', payload);
      const eventId = res.data?.data?.id || res.data?.id;
      if (bannerFile && eventId) {
        await uploadBannerForEvent(eventId);
      }
      showToast('Event created', 'Event created successfully!', 'success');
      navigate('/organizer/events');
    } catch (err) {
      const { fieldErrors, message } = mapEventFormErrors(err);
      if (Object.keys(fieldErrors).length) setErrors((prev) => ({ ...prev, ...fieldErrors }));
      const status = err?.response?.status;
      if (Object.keys(fieldErrors).length) {
        showToast('Save failed', message || 'Please fix the highlighted fields.', 'error');
      } else {
        const msg = friendlyErrorMessage(err, 'Failed to save event. Please try again.');
        setSaveError({ message: msg, kind: 'draft' });
        showToast('Save failed', msg, 'error');
      }
    } finally {
      setSavingDraft(false);
    }
  }, [validateForm, buildPayload, bannerFile, uploadBannerForEvent, navigate]);

  const handlePublish = useCallback(async (e) => {
    e.preventDefault();
    if (!validateForm()) return;
    setSaveError(null);
    setPublishing(true);
    try {
      const payload = buildPayload('published');
      const res = await api.post('/organizer/events', payload);
      const created = res.data?.data || res.data;
      const eventId = created?.id;
      if (bannerFile && eventId) {
        await uploadBannerForEvent(eventId);
      }
      // Tier 0 first event: the API may hold it in pending_review
      // instead of publishing — say so, never claim it is on sale.
      if (created?.raw_status === 'pending_review' || created?.status === 'pending_review') {
        showToast(
          'Submitted for admin review',
          'Your first event is pending admin review and is not on sale yet.',
          'success',
        );
      } else {
        showToast('Event published', 'Event created successfully!', 'success');
      }
      navigate('/organizer/events');
    } catch (err) {
      const { fieldErrors, message } = mapEventFormErrors(err);
      if (Object.keys(fieldErrors).length) setErrors((prev) => ({ ...prev, ...fieldErrors }));
      const status = err?.response?.status;
      if (Object.keys(fieldErrors).length) {
        showToast('Publish failed', message || 'Please fix the highlighted fields.', 'error');
      } else {
        const msg = friendlyErrorMessage(err, 'Failed to save event. Please try again.');
        setSaveError({ message: msg, kind: 'publish' });
        showToast('Publish failed', msg, 'error');
      }
    } finally {
      setPublishing(false);
    }
  }, [validateForm, buildPayload, bannerFile, uploadBannerForEvent, navigate]);

  const isSaving = savingDraft || publishing;

  return (
    <div className="min-h-screen bg-[#F7F8FA] p-4 sm:p-6 md:p-10 pb-28">
      <div className="mx-auto max-w-3xl">
        {/* Header */}
        <div className="mb-8 text-center md:text-left">
          <Link to="/organizer/events" className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-[#999999] hover:text-[#333333] mb-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]">
            ← Back to Events
          </Link>
          <h1 className="text-3xl font-bold text-[#333333] tracking-tight" style={{ fontFamily: 'Inter, system-ui, sans-serif', lineHeight: '1.2' }}>
            Create New Event
          </h1>
          <p className="mt-2 text-sm text-[#999999]">Fill in the details below to create your event.</p>
        </div>

        {/* Progress indicator */}
        <div className="bg-white rounded-xl p-4 shadow-sm mb-6 border border-[#E3E4E6] flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span aria-current="step" className="px-3 py-1 rounded-full bg-[#4f46e5] text-white">Basic Info</span>
          <span className="text-[#D1D2D4]">—</span>
          <span className="px-3 py-1 rounded-full bg-[#F7F8FA] text-[#999999] border border-[#E3E4E6]">Venue</span>
          <span className="text-[#D1D2D4]">—</span>
          <span className="px-3 py-1 rounded-full bg-[#F7F8FA] text-[#999999] border border-[#E3E4E6]">Tickets</span>
          <span className="text-[#D1D2D4]">—</span>
          <span className="px-3 py-1 rounded-full bg-[#F7F8FA] text-[#999999] border border-[#E3E4E6]">Media</span>
        </div>

        <form onSubmit={handlePublish} noValidate>
          {/* Card: Basic Information */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1" style={{ fontWeight: 600, fontSize: '1.5rem', lineHeight: '1.3' }}>Basic Information</h2>
            <p className="text-sm text-[#999999] mb-6">Core event details</p>

            <div className="grid md:grid-cols-2 gap-4 [&>*]:min-w-0">
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-title">Event Title *</label>
                <input
                  id="event-title"
                  name="title"
                  aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? 'event-title-error' : undefined}
                  value={form.title}
                  onChange={handleInputChange}
                  onBlur={handleBlur}
                  disabled={isSaving}
                  placeholder="e.g. Summer Concert 2025"
                  className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm text-[#333333] placeholder:text-[#B3B3B3] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors.title ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                  required
                />
                {errors.title && <p id="event-title-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.title}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-category">Category</label>
                <select
                  id="event-category"
                  name="category"
                  value={form.category}
                  onChange={handleInputChange}
                  disabled={isSaving}
                  className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm text-[#333333] focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20"
                >
                  <option value="concert">Concert</option>
                  <option value="festival">Festival</option>
                  <option value="workshop">Workshop</option>
                  <option value="networking">Networking</option>
                  <option value="conference">Conference</option>
                </select>
              </div>

              <div className="flex items-center gap-3 pt-6">
                <label htmlFor="event-public" className="flex min-h-[44px] items-center gap-2 text-sm font-medium text-[#333333] cursor-pointer">
                  <input
                    type="checkbox"
                    id="event-public" name="isPublic"
                    checked={form.isPublic}
                    onChange={handleInputChange}
                    disabled={isSaving}
                    className="h-4 w-4 rounded border-[#D1D2D4] text-[#4f46e5] focus:ring-[#4f46e5]"
                  />
                  Public Event
                </label>
                <span className="text-xs text-[#999999]">Visible to everyone</span>
              </div>

              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-start-date">Start Date *</label>
                <input
                  id="event-start-date" name="startDate"
                  aria-invalid={Boolean(errors.startDate)} aria-describedby={errors.startDate ? 'event-start-date-error' : undefined}
                  type="date"
                  value={form.startDate}
                  onChange={handleInputChange}
                  onBlur={handleBlur}
                  disabled={isSaving}
                  className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors.startDate ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                />
                {errors.startDate && <p id="event-start-date-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.startDate}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-start-time">Start Time *</label>
                <input
                  id="event-start-time" name="startTime"
                  aria-invalid={Boolean(errors.startTime)} aria-describedby={errors.startTime ? 'event-start-time-error' : undefined}
                  type="time"
                  value={form.startTime}
                  onChange={handleInputChange}
                  onBlur={handleBlur}
                  disabled={isSaving}
                  className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors.startTime ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                />
                {errors.startTime && <p id="event-start-time-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.startTime}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-end-date">End Date</label>
                <input
                  id="event-end-date" name="endDate"
                  type="date"
                  value={form.endDate}
                  onChange={handleInputChange}
                  disabled={isSaving}
                  aria-invalid={Boolean(errors.endDate)} aria-describedby={errors.endDate ? 'event-end-date-error' : undefined}
                  className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20 ${errors.endDate ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                />
                {errors.endDate && <p id="event-end-date-error" className="mt-1 text-xs text-[#dc2626]" role="alert">{errors.endDate}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-end-time">End Time</label>
                <input
                  id="event-end-time" name="endTime"
                  type="time"
                  value={form.endTime}
                  onChange={handleInputChange}
                  disabled={isSaving}
                  className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-description">Description</label>
                <RichTextEditor
                  id="event-description"
                  value={form.description}
                  onChange={(html) => setForm((prev) => ({ ...prev, description: html }))}
                  disabled={isSaving}
                  placeholder="Describe your event..."
                  maxLength={5000}
                  error={errors.description}
                />
              </div>
            </div>
          </div>

          {/* Card: Venue */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1">Venue</h2>
            <p className="text-sm text-[#999999] mb-6">Where will the event take place?</p>
            <div className="grid md:grid-cols-2 gap-4 [&>*]:min-w-0">
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-venue-name">Venue Name</label>
                <input
                  id="event-venue-name" name="venueName"
                  value={form.venueName}
                  onChange={handleInputChange}
                  disabled={isSaving}
                  placeholder="e.g. Central Park Arena"
                  className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-capacity">Total Capacity *</label>
                <input
                  id="event-capacity" name="capacity"
                  aria-invalid={Boolean(errors.capacity)} aria-describedby={errors.capacity ? 'event-capacity-error' : undefined}
                  type="number"
                  min="1"
                  value={form.capacity}
                  onChange={handleInputChange}
                  onBlur={handleBlur}
                  disabled={isSaving}
                  placeholder="e.g. 500"
                  required
                  className={`w-full rounded-lg border bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors.capacity ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                />
                {errors.capacity && <p id="event-capacity-error" role="alert" className="mt-1 text-xs text-[#dc2626]">{errors.capacity}</p>}
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-[#333333] mb-1" htmlFor="event-venue-address">Venue Address</label>
                <input
                  id="event-venue-address" name="venueAddress"
                  value={form.venueAddress}
                  onChange={handleInputChange}
                  disabled={isSaving}
                  placeholder="e.g. 123 Main St, City — map preview appears as you type"
                  className="w-full rounded-lg border border-[#D1D2D4] bg-white min-h-[44px] py-2.5 px-3 text-base sm:text-sm focus:outline-none focus:border-[#4f46e5] focus:ring-2 focus:ring-[#4f46e5]/20"
                />
                <div className="mt-3 h-32 rounded-lg bg-[#F7F8FA] border border-dashed border-[#D1D2D4] flex items-center justify-center text-xs text-[#999999]">
                  Map placeholder — location preview
                </div>
              </div>
            </div>
          </div>

          {/* Card: Tickets */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-xl font-semibold text-[#333333]">Tickets</h2>
                <p className="text-sm text-[#999999] mt-1">Add ticket tiers with different prices and quantities.</p>
              </div>
              <span className="text-xs font-medium text-[#999999] bg-[#F7F8FA] border border-[#E3E4E6] px-2 py-1 rounded-full">{tiers.length}/10 tiers</span>
            </div>

            <div className="space-y-3">
              {tiers.map((tier, i) => (
                <div key={i} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 bg-[#F7F8FA] rounded-lg border border-[#E3E4E6]">
                  <div className="md:col-span-5">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-name-${i}`}>Tier Name *</label>
                    <input
                      id={`tier-name-${i}`} aria-invalid={Boolean(errors[`tierName-${i}`])} aria-describedby={errors[`tierName-${i}`] ? `tier-name-${i}-error` : undefined}
                      value={tier.name}
                      onChange={(e) => updateTier(i, 'name', e.target.value)}
                      onBlur={() => {
                        if (!tier.name.trim()) setErrors((p) => ({ ...p, [`tierName-${i}`]: 'Tier name required' }));
                        else setErrors((p) => { const n = { ...p }; delete n[`tierName-${i}`]; return n; });
                      }}
                      disabled={isSaving}
                      placeholder="e.g. Regular, VIP"
                      className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors[`tierName-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                    />
                    {errors[`tierName-${i}`] && <p id={`tier-name-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierName-${i}`]}</p>}
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-price-${i}`}>Price *</label>
                        <p className="text-xs text-[#999999] mb-1">Free tiers are not supported — price must be greater than 0.</p>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      id={`tier-price-${i}`} aria-invalid={Boolean(errors[`tierPrice-${i}`])} aria-describedby={errors[`tierPrice-${i}`] ? `tier-price-${i}-error` : undefined}
                      value={tier.price}
                      onChange={(e) => updateTier(i, 'price', e.target.value)}
                      disabled={isSaving}
                      placeholder="25.00"
                      className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors[`tierPrice-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                    />
                    {errors[`tierPrice-${i}`] && <p id={`tier-price-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierPrice-${i}`]}</p>}
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-medium text-[#333333] mb-1" htmlFor={`tier-quantity-${i}`}>Quantity *</label>
                    <input
                      type="number"
                      min="1"
                      id={`tier-quantity-${i}`} aria-invalid={Boolean(errors[`tierQuantity-${i}`])} aria-describedby={errors[`tierQuantity-${i}`] ? `tier-quantity-${i}-error` : undefined}
                      value={tier.quantity}
                      onChange={(e) => updateTier(i, 'quantity', e.target.value)}
                      disabled={isSaving}
                      placeholder="100"
                      className={`w-full rounded-lg border bg-white min-h-[44px] py-2 px-3 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 focus:border-[#4f46e5] ${errors[`tierQuantity-${i}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4]'}`}
                    />
                    {errors[`tierQuantity-${i}`] && <p id={`tier-quantity-${i}-error`} role="alert" className="mt-1 text-xs text-[#dc2626]">{errors[`tierQuantity-${i}`]}</p>}
                  </div>
                  <div className="md:col-span-1 flex items-end">
                    <button
                      type="button"
                      onClick={() => removeTier(i)}
                      disabled={isSaving || tiers.length <= 1}
                      className="w-full min-h-[44px] rounded-lg border border-[#E3E4E6] bg-white py-2 text-xs font-medium text-[#4f46e5] hover:bg-[#4f46e5] hover:text-white hover:border-[#4f46e5] disabled:opacity-40 transition-colors"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={addTier}
              disabled={isSaving}
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-[#4f46e5] border border-[#4f46e5] hover:bg-[#4f46e5] hover:text-white transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]"
            >
              + Add Tier
            </button>
          </div>

          {/* Card: Media */}
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-6 md:p-8 shadow-sm mb-6">
            <h2 className="text-xl font-semibold text-[#333333] mb-1">Media</h2>
            <p className="text-sm text-[#999999] mb-4">Event banner — 1200×628 JPG/PNG/GIF/WEBP, max 5MB</p>

            {bannerPreview ? (
              <div className="mb-4 relative group">
                <img src={bannerPreview} alt="Banner preview" className="w-full rounded-lg h-48 object-cover border border-[#E3E4E6]" />
                <button
                  type="button"
                  onClick={() => { setBannerFile(null); setBannerPreview(''); if (fileInputRef.current) fileInputRef.current.value = ''; }}
                  className="absolute top-2 right-2 inline-flex min-h-[44px] items-center bg-white/90 backdrop-blur px-3 py-1 rounded-full text-xs font-medium text-[#333333] border border-[#E3E4E6] hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]"
                >
                  Replace
                </button>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isSaving}
              className="w-full min-h-[44px] border-2 border-dashed rounded-xl p-8 text-center hover:border-[#4f46e5] hover:bg-[#4f46e5]/5 transition-colors group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5]"
            >
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#F7F8FA] border border-[#E3E4E6] group-hover:border-[#4f46e5]/30">
                <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-6 w-6 text-[#4f46e5]"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" /><circle cx="12" cy="13" r="3.5" /></svg>
              </div>
              <p className="text-sm font-medium text-[#333333]">Add Cover Image</p>
              <p className="text-xs text-[#999999] mt-1">Click to upload banner image</p>
            </button>
            <input ref={fileInputRef} type="file" className="hidden" accept="image/jpeg,image/png,image/gif,image/webp" aria-label="Upload banner image" onChange={handleBannerChange} />
          </div>

          {saveError && (
            <div role="alertdialog" aria-label="Save failed"
              className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <p>{saveError.message}</p>
              <button type="button" disabled={isSaving}
                onClick={() => {
                  const retry = saveError.kind === 'draft' ? handleSaveDraft : handlePublish;
                  void retry({ preventDefault() {} });
                }}
                className="mt-2 inline-flex min-h-[44px] items-center font-semibold underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4f46e5] rounded">
                Retry
              </button>
            </div>
          )}

          {/* Sticky footer */}
          <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-[#E3E4E6] shadow-[0_-4px_12px_rgba(0,0,0,0.05)]">
            <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex gap-3">
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={isSaving}
                className="flex-1 min-w-0 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-3 rounded-lg text-sm font-semibold bg-white text-[#333333] border border-[#D1D2D4] hover:bg-[#F7F8FA] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {savingDraft ? (
                  <>
                    <span className="h-4 w-4 border-2 border-[#999999] border-t-transparent rounded-full animate-spin" />
                    Saving...
                  </>
                ) : 'Save Draft'}
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="flex-1 min-w-0 inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-3 rounded-lg text-sm font-semibold bg-[#4f46e5] text-white hover:bg-[#4338ca] shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {publishing ? (
                  <>
                    <span className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Publishing...
                  </>
                ) : 'Publish Event'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EventCreatePage;
