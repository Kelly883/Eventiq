import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate, useParams, useOutletContext } from 'react-router-dom';
import { showToast, showToastWithAction } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { ticketingService } from '../services/ticketingService';
import { useUnsavedChangesBlocker } from '../hooks/useUnsavedChangesBlocker';
import { useTicketTiers } from '../hooks/useTicketTiers';
import { mapTicketingErrors, MAX_TICKET_TIERS, validateTicketTiers } from '../utils/ticketingErrors';
import { clearTicketingDraft, consumeTicketingDraft, saveTicketingDraft } from '../utils/ticketingDraft';
import { useAuthContext } from '../../auth/context/AuthContext';
import { isoToLocalInput } from '../../pricing/utils';

/**
 * Ticket Tier Management — /organizer/events/:eventId/ticketing
 * Loads event + tiers, allows inline editing of tiers, tracks dirty state,
 * saves via PUT /organizer/events/:eventId/ticketing, shows success toast + refresh,
 * and blocks navigation when unsaved changes exist (beforeunload + manual interceptor).
 */
const TicketTierManagementPage = () => {
  const { eventId, tierId } = useParams();
  const navigate = useNavigate();
  // Present when rendered under OrganizerEventLayout; null standalone.
  const outletContext = useOutletContext();
  // Audit #92: preserved drafts are bound to the account that wrote
  // them. The hook throws without an AuthProvider (standalone tests);
  // the app always renders this page inside one. The ref keeps the
  // last known account id so a 401 that already cleared auth state
  // still binds the draft to the expiring account, not to nobody.
  let authUserId = null;
  try {
    authUserId = useAuthContext()?.user?.id ?? null;
  } catch {
    authUserId = null;
  }
  const authUserIdRef = useRef(null);
  if (authUserId != null && authUserId !== '') authUserIdRef.current = authUserId;

  const [event, setEvent] = useState(null);
  // PRD 222: tiers + saved snapshot + reset live in useTicketTiers.
  const {
    tiers, setTiers, setInitialTiers, resetTiers, isDirty,
  } = useTicketTiers(eventId, { autoLoad: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [savedAt, setSavedAt] = useState(null);
  const [deletedSoldTier, setDeletedSoldTier] = useState(false);

  const fetchData = useCallback(async () => {
    if (!eventId) {
      setError('Missing event ID');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    // A fresh load (initial, event switch, or post-save refresh) must not
    // carry a stale sold-tier deletion confirmation into the next save.
    setDeletedSoldTier(false);
    try {
      const { event: ev, tiers: t } = await ticketingService.getTicketTiers(eventId);
      if (!ev || !ev.id) {
        // fallback: try direct event fetch shape
        setError('Event not found');
        setLoading(false);
        return;
      }
      setEvent(ev);
      // Normalize tiers: ensure at least one if empty for UX
      const normalized = t.length ? t.map((tier) => ({
        id: tier.id,
        name: tier.name || '',
        description: tier.description || tier.benefits_description || '',
        max_per_customer: tier.max_per_customer ?? null,
        min_purchase: tier.min_purchase ?? 1,
        max_purchase: tier.max_purchase ?? null,
        early_bird_price: tier.early_bird_price ?? null,
        early_bird_end_date: isoToLocalInput(tier.early_bird_end_date),
        tier_image_url: tier.tier_image_url || '',
        sold_count: tier.sold_count ?? 0,
        price: tier.price != null ? String(tier.price) : '',
        quantity: tier.quantity != null ? String(tier.quantity) : tier.available_count != null ? String(tier.available_count) : '',
        is_active: tier.is_active ?? true,
        tier_order: tier.tier_order ?? 0,
        status: tier.status || 'published',
        currency: tier.currency || 'NGN',
        sales_start_date: isoToLocalInput(tier.sales_start_date),
        sales_end_date: isoToLocalInput(tier.sales_end_date),
      })) : [];
      setInitialTiers(normalized);
      // PRD 307: edits preserved across a session-expiry login redirect
      // are restored (still unsaved) when the organizer returns.
      // Audit #92: only for the account that wrote the draft — a
      // different organizer in the same tab gets the saved tiers,
      // and the foreign/legacy draft is discarded.
      const restored = consumeTicketingDraft(sessionStorage, eventId, authUserId);
      setTiers(Array.isArray(restored) && restored.length ? restored : normalized);
    } catch (err) {
      const status = err?.response?.status;
      if (status === 401) navigate('/login');
      else if (status === 404) setError('Event not found');
      else if (status === 403) setError("Access Denied. You don't have permission to edit this event.");
      else if (status === 429) setError('Too many requests, please wait a moment and try again.');
      else setError('Something went wrong. Failed to load ticket tiers. Please try again later.');
    } finally {
      setLoading(false);
    }
    // authUserId: if auth resolves after first load, re-run so a
    // draft bound to this account is restored (and a foreign one
    // discarded) instead of being stranded by the unknown account.
  }, [eventId, navigate, authUserId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);


  // Reliable guard: data-router useBlocker covers link clicks, navigate(),
  // and browser back/forward before the transition commits; the hook also
  // registers beforeunload for refresh/tab-close.
  const blocker = useUnsavedChangesBlocker(isDirty && !saving, undefined, undefined, true);

  const updateTier = useCallback((idx, field, value) => {
    setTiers((prev) => prev.map((t, i) => (i === idx ? { ...t, [field]: value } : t)));
    setSavedAt(null);
    // clear per-field error as user types
    setFieldErrors((prev) => {
      const copy = { ...prev };
      delete copy[`${field}-${idx}`];
      // map price -> price, name -> name, description -> description
      return copy;
    });
  }, []);

  const addTier = useCallback(() => {
    if (tiers.length >= MAX_TICKET_TIERS) {
      showToast('Limit reached', `Maximum ${MAX_TICKET_TIERS} tiers per event.`, 'warning');
      return;
    }
    setSavedAt(null);
    setTiers((prev) => [...prev, {
      name: '',
      description: '',
      price: '',
      quantity: '',
      is_active: true,
      // Published, matching the service/backend default — a draft tier
      // would be created invisible to buyers with no UI to publish it.
      status: 'published',
      currency: 'NGN',
      tier_order: prev.length,
      sold_count: 0,
      min_purchase: 1,
      max_purchase: null,
      max_per_customer: null,
      early_bird_price: null,
      early_bird_end_date: '',
      tier_image_url: '',
      sales_start_date: '',
      sales_end_date: '',
    }]);
  }, [tiers.length]);

  const removeTier = useCallback((idx) => {
    const tier = tiers[idx];
    const sold = tier?.sold_count ?? 0;
    const message = sold > 0
      ? `'${tier.name || 'This tier'}' has ${sold} ticket(s) already sold. Deleting it stops future sales; sold tickets stay valid. Delete anyway?`
      : 'Delete this tier? This cannot be undone.';
    if (!window.confirm(message)) return;
    if (sold > 0) setDeletedSoldTier(true);
    setSavedAt(null);
    setTiers((prev) => prev.filter((_, i) => i !== idx));
  }, [tiers]);

  const moveTier = useCallback((idx, direction) => {
    setSavedAt(null);
    setTiers((prev) => {
      const next = [...prev];
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= next.length) return prev;
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      return next.map((t, i) => ({ ...t, tier_order: i }));
    });
  }, []);

  const handleSave = useCallback(async () => {
    const nextErrors = validateTicketTiers(tiers);
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      const first = Object.values(nextErrors)[0];
      showToast('Validation failed', first, 'error');
      return false;
    }
    setSaving(true);
    try {
      await ticketingService.updateTicketTiers(eventId, tiers, { confirmDeleteSoldTiers: deletedSoldTier });
      showToast('Ticket tiers saved', 'Ticket tiers updated successfully!', 'success');
      setSavedAt(new Date());
      // Refresh list from backend to get IDs/normalized data, and the
      // layout's tier-count badge.
      await fetchData();
      outletContext?.refreshEvent?.();
      return true;
    } catch (err) {
      const status = err?.response?.status ?? null;
      if (status === 422) {
        const { fieldErrors: mapped, message } = mapTicketingErrors(err);
        if (Object.keys(mapped).length) setFieldErrors(mapped);
        showToast('Validation error', message || 'Please fix the highlighted fields.', 'error');
      } else if (!err?.response) {
        // PRD 307: network failure — connection copy with a Retry action;
        // the form stays editable with its data.
        showToastWithAction(
          'Failed to save tiers',
          'Check your connection and try again.',
          'error',
          'Retry',
          () => handleSaveRef.current?.(),
        );
      } else if (status === 401) {
        // Session expired mid-save: preserve edits for after
        // re-login, bound to this account (audit #92).
        saveTicketingDraft(sessionStorage, eventId, authUserIdRef.current, tiers);
        showToast('Session expired', 'Please log in again. Your tier edits are preserved.', 'warning');
        navigate('/login');
      } else if (status === 404) {
        showToast('Event no longer exists', 'This event was deleted. Returning to your events.', 'error');
        navigate('/organizer/events');
      } else if (status === 409) {
        showToast('Tiers changed', 'A tier was changed or deleted on the server. The latest tiers have been reloaded.', 'warning');
        await fetchData();
      } else if (status === 400) {
        showToast('Save failed', 'Invalid tier data. Please review the tiers and try again.', 'error');
      } else if (status === 403) {
        showToast('Save failed', "You don't have permission to edit this event.", 'error');
      } else if (status === 429) {
        showToast('Save failed', 'Too many requests, please wait a moment and try again.', 'error');
      } else {
        showToast('Save failed', 'Server error. Please try again later.', 'error');
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [tiers, eventId, fetchData, deletedSoldTier, outletContext, navigate]);
  const handleSaveRef = useRef(null);
  handleSaveRef.current = handleSave;

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10">
        <div className="mx-auto max-w-4xl space-y-6">
          <Skeleton variant="card" count={1} />
          <Skeleton variant="table" count={4} />
        </div>
      </div>
    );
  }

  if (error) {
    const is404 = error.toLowerCase().includes('not found');
    return (
      <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10">
        <div className="mx-auto max-w-2xl text-center bg-white rounded-xl border border-[#E3E4E6] p-6 sm:p-10 shadow-sm">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#F7F8FA] border border-[#E3E4E6] text-2xl">
            {is404 ? '🔍' : '⚠️'}
          </div>
          <h2 className="text-2xl font-bold text-[#333333]">{is404 ? 'Event Not Found' : 'Unable to load tiers'}</h2>
          <p className="mt-2 text-sm text-[#999999]">{error}</p>
          <p className="mt-1 text-xs text-[#B3B3B3] break-all">Event ID: {eventId}</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link to="/organizer/events" className="inline-flex px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca]">← Back to Events</Link>
            <button type="button" onClick={fetchData} className="px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium text-[#333333] hover:bg-[#F7F8FA]">Retry</button>
          </div>
        </div>
      </div>
    );
  }

  const focusedTierId = tierId ? String(tierId) : null;

  return (
    <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10 pb-24">
      <div className="mx-auto max-w-4xl">
        {/* Header */}
        <div className="mb-6">
          <Link to="/organizer/events" className="inline-flex items-center gap-2 text-sm font-medium text-[#999999] hover:text-[#333333] mb-3">
            ← Back to Events
          </Link>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h1 className="text-3xl font-bold text-[#333333] tracking-tight" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
                Ticket Tiers
              </h1>
              <p className="mt-1 text-sm text-[#999999]">
                {event ? (
                  <>Managing tiers for <span className="font-semibold text-[#333333]">{event.title || `Event #${eventId}`}</span></>
                ) : (
                  `Event #${eventId}`
                )}
                {tiers.length ? ` — ${tiers.length} tier${tiers.length === 1 ? '' : 's'}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Link
                to={`/organizer/events/${eventId}/edit`}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium text-[#333333] hover:bg-[#F7F8FA]"
              >
                ✎ Edit Event
              </Link>
            </div>
          </div>
        </div>

        {/* Event management tabs — clarifies ticketing vs inventory vs pricing */}
        <div className="bg-white rounded-xl border border-[#E3E4E6] p-1.5 mb-6 shadow-sm flex flex-wrap gap-1">
          <Link
            to={`/organizer/events/${eventId}/ticketing`}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-[#4f46e5] text-white shadow-sm"
            aria-current="page"
          >
            🎟️ Ticket Tiers
          </Link>
          <Link
            to={`/organizer/events/${eventId}/inventory`}
            className="px-4 py-2 rounded-lg text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] border border-transparent"
          >
            📦 Inventory
          </Link>
          <Link
            to={`/organizer/events/${eventId}/pricing`}
            className="px-4 py-2 rounded-lg text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] border border-transparent"
          >
            💰 Pricing
          </Link>
          <span className="ml-auto hidden md:inline-flex items-center text-xs text-[#999999] px-2">
            Tiers = what you sell • Inventory = how many / adjustments • Pricing = windows & rules
          </span>
        </div>

        {/* Event summary card */}
        {event && (
          <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 mb-6 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm min-w-0">
              <p className="font-semibold text-[#333333] break-words">{event.title}</p>
              <p className="text-xs text-[#999999]">{event.venue_name || event.venueName || 'No venue'} • {event.start_datetime ? new Date(event.start_datetime).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : (event.start_date || event.startDate || '')}</p>
              {(event.updated_at || event.updatedAt) && (
                <p className="mt-1 text-xs text-[#B3B3B3]">
                  Last saved: {new Date(event.updated_at || event.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </p>
              )}
            </div>
            <span className={`px-2 py-1 rounded text-xs font-medium border ${event.status === 'draft' ? 'bg-[#FFDA6B]/30 text-[#333333] border-[#FFDA6B]' : 'bg-[#4ECDC4]/10 text-[#333333] border-[#4ECDC4]/20'}`}>
              {event.status || 'published'}
            </span>
          </div>
        )}

        {/* Tiers list — PRD 307: whole form disabled while saving */}
        <fieldset disabled={saving} className="bg-white rounded-xl border border-[#E3E4E6] shadow-sm p-4 sm:p-6 md:p-8 m-0 min-w-0">
          {tiers.length === 0 ? (
            <div className="text-center py-10">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#F7F8FA] border border-[#E3E4E6]">🎟️</div>
              <h3 className="text-sm font-semibold text-[#333333]">No ticket tiers yet</h3>
              <p className="mt-1 text-xs text-[#999999]">Add your first tier to start selling tickets.</p>
              <button type="button" onClick={addTier} className="mt-4 inline-flex px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca]">+ Add Tier</button>
            </div>
          ) : (
            <div className="space-y-4">
              {tiers.map((tier, idx) => {
                const isFocused = focusedTierId && String(tier.id) === focusedTierId;
                return (
                  <div
                    key={tier.id || `new-${idx}`}
                    id={`tier-${tier.id || idx}`}
                    data-tier-index={idx}
                    data-has-errors={Object.keys(fieldErrors).some((k) => k.endsWith(`-${idx}`)) ? 'true' : 'false'}
                    className={`rounded-lg border p-4 ${isFocused ? 'border-[#4f46e5] bg-[#4f46e5]/5 shadow-sm' : 'border-[#E3E4E6] bg-[#F7F8FA]'} ${isFocused ? 'ring-1 ring-[#4f46e5]/20' : ''}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <h3 className="text-sm font-semibold text-[#333333] flex items-center gap-2">
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => moveTier(idx, -1)}
                            disabled={idx === 0}
                            className="inline-flex items-center justify-center w-5 h-5 rounded text-[#999999] hover:text-[#333333] hover:bg-[#E3E4E6] disabled:opacity-30 disabled:cursor-not-allowed"
                            title="Move up"
                          >▲</button>
                          <button
                            type="button"
                            onClick={() => moveTier(idx, 1)}
                            disabled={idx === tiers.length - 1}
                            className="inline-flex items-center justify-center w-5 h-5 rounded text-[#999999] hover:text-[#333333] hover:bg-[#E3E4E6] disabled:opacity-30 disabled:cursor-not-allowed"
                            title="Move down"
                          >▼</button>
                        </span>
                        Tier {idx + 1}
                        {isFocused && <span className="text-xs font-normal text-[#4f46e5] bg-white border border-[#4f46e5]/20 px-2 py-0.5 rounded-full">editing</span>}
                        {!tier.is_active && <span className="text-xs text-[#999999]">(inactive)</span>}
                        {(tier.sold_count ?? 0) > 0 && <span className="text-xs text-[#999999]">({tier.sold_count} sold)</span>}
                      </h3>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => removeTier(idx)} className="text-xs font-medium text-[#dc2626] hover:bg-white border border-transparent hover:border-[#dc2626]/20 px-2 py-1 rounded">
                          Delete
                        </button>
                      </div>
                    </div>

                    <div className="grid md:grid-cols-2 gap-3 [&>*]:min-w-0">
                      <div>
                        <label className="block text-xs font-medium text-[#333333] mb-1">Name *</label>
                        <input
                          value={tier.name}
                          onChange={(e) => updateTier(idx, 'name', e.target.value)}
                          placeholder="e.g. Regular, VIP, Early Bird"
                          className={`w-full rounded-lg border bg-white py-2 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${fieldErrors[`name-${idx}`] ? 'border-[#dc2626] focus:border-[#dc2626]' : 'border-[#D1D2D4] focus:border-[#4f46e5]'}`}
                        />
                        {fieldErrors[`name-${idx}`] && <p className="mt-1 text-xs text-[#dc2626]">{fieldErrors[`name-${idx}`]}</p>}
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#333333] mb-1">Price (NGN) *</label>
                        <p className="text-xs text-[#999999] mb-1">Free tiers are not supported — price must be greater than 0.</p>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={tier.price}
                          onChange={(e) => updateTier(idx, 'price', e.target.value)}
                          placeholder="2500"
                          className={`w-full rounded-lg border bg-white py-2 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${fieldErrors[`price-${idx}`] ? 'border-[#dc2626] focus:border-[#dc2626]' : 'border-[#D1D2D4] focus:border-[#4f46e5]'}`}
                        />
                        {fieldErrors[`price-${idx}`] && <p className="mt-1 text-xs text-[#dc2626]">{fieldErrors[`price-${idx}`]}</p>}
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-xs font-medium text-[#333333] mb-1">Description (optional)</label>
                        <textarea
                          value={tier.description}
                          onChange={(e) => updateTier(idx, 'description', e.target.value)}
                          placeholder="What's included? Benefits, perks... (optional, max 2000)"
                          rows={2}
                          className={`w-full rounded-lg border bg-white py-2 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${fieldErrors[`description-${idx}`] ? 'border-[#dc2626] focus:border-[#dc2626]' : 'border-[#D1D2D4] focus:border-[#4f46e5]'}`}
                        />
                        {fieldErrors[`description-${idx}`] ? (
                          <p className="mt-1 text-xs text-[#dc2626]">{fieldErrors[`description-${idx}`]}</p>
                        ) : (
                          <p className="mt-1 text-xs text-[#B3B3B3]">{tier.description.length}/2000</p>
                        )}
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#333333] mb-1">
                          {tier.id ? 'Quantity (read-only)' : 'Quantity (initial stock)'}
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={tier.quantity}
                          readOnly={!!tier.id}
                          onChange={(e) => { if (!tier.id) updateTier(idx, 'quantity', e.target.value); }}
                          placeholder={tier.id ? '—' : '100'}
                          className={`w-full rounded-lg border bg-white py-2 px-3 text-sm ${tier.id ? 'border-[#E3E4E6] text-[#999999] cursor-not-allowed' : 'border-[#D1D2D4] focus:outline-none focus:border-[#4f46e5]'}`}
                        />
                        {fieldErrors[`quantity-${idx}`] ? (
                          <p className="mt-1 text-xs text-[#dc2626]">{fieldErrors[`quantity-${idx}`]}</p>
                        ) : (
                          <p className="mt-1 text-xs text-[#999999]">
                            {tier.id ? 'Use the Inventory tab to adjust stock for existing tiers' : 'Set initial available tickets for this new tier'}
                          </p>
                        )}
                      </div>
                      <div className="flex items-end gap-3">
                        <label className="flex items-center gap-2 text-sm text-[#333333]">
                          <input type="checkbox" checked={!!tier.is_active} onChange={(e) => updateTier(idx, 'is_active', e.target.checked)} className="h-4 w-4 rounded border-[#D1D2D4] text-[#4f46e5] focus:ring-[#4f46e5]" />
                          Active
                        </label>
                        <span className="text-xs text-[#B3B3B3]">Visible to buyers</span>
                      </div>
                      {[
                        ['early_bird_price', 'Early bird price (NGN, optional)', 'number', { min: '0.01', step: '0.01', placeholder: 'e.g. 4000' }],
                        ['early_bird_end_date', 'Early bird end date', 'datetime-local', {}],
                        ['sales_start_date', 'Sales start date', 'datetime-local', {}],
                        ['sales_end_date', 'Sales end date', 'datetime-local', {}],
                        ['max_per_customer', 'Max tickets per customer (optional)', 'number', { min: '1', step: '1', placeholder: 'No limit' }],
                        ['tier_image_url', 'Tier image URL (optional)', 'url', { placeholder: 'https://…' }],
                      ].map(([field, label, type, extra]) => (
                        <div key={field}>
                          <label htmlFor={`tier-${idx}-${field}`} className="block text-xs font-medium text-[#333333] mb-1">{label}</label>
                          <input
                            id={`tier-${idx}-${field}`}
                            type={type}
                            {...extra}
                            value={tier[field] ?? ''}
                            onChange={(e) => updateTier(idx, field, e.target.value)}
                            className={`w-full rounded-lg border bg-white py-2 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 ${fieldErrors[`${field}-${idx}`] ? 'border-[#dc2626]' : 'border-[#D1D2D4] focus:border-[#4f46e5]'}`}
                          />
                          {fieldErrors[`${field}-${idx}`] && (
                            <p className="mt-1 text-xs text-[#dc2626]">{fieldErrors[`${field}-${idx}`]}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={addTier}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#4f46e5] text-sm font-medium text-[#4f46e5] hover:bg-[#4f46e5] hover:text-white transition-colors"
            >
              + Add Tier
            </button>
            {tiers.length > 0 && (
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !isDirty}
                className="inline-flex items-center gap-2 px-6 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca] disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
              >
                {saving ? (
                  <>
                    <span className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Saving...
                  </>
                ) : (
                  'Save Changes'
                )}
              </button>
            )}
            {isDirty && !saving && (
              <>
                <span className="inline-flex items-center text-xs font-medium text-[#4f46e5] bg-[#4f46e5]/10 border border-[#4f46e5]/20 px-3 py-2 rounded-lg">
                  ● Unsaved changes
                </span>
                <button
                  type="button"
                  onClick={() => {
                    resetTiers();
                    setDeletedSoldTier(false);
                    setFieldErrors({});
                    setSavedAt(null);
                    clearTicketingDraft(sessionStorage, eventId);
                  }}
                  className="inline-flex items-center px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium text-[#333333] hover:bg-[#F7F8FA]"
                >
                  Discard changes
                </button>
              </>
            )}
            {!isDirty && savedAt && !saving && (
              <span className="inline-flex items-center text-xs font-medium text-[#4ECDC4] bg-[#4ECDC4]/10 border border-[#4ECDC4]/20 px-3 py-2 rounded-lg">
                ✓ Saved at {savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
        </fieldset>


        {blocker?.state === 'blocked' && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="unsaved-tiers-title">
            <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
              <h2 id="unsaved-tiers-title" className="text-lg font-bold text-[#333333]">Unsaved ticket tier changes</h2>
              <p className="mt-2 text-sm text-[#666666]">You have unsaved ticket tier changes. Do you want to save them before leaving?</p>
              <div className="mt-6 flex flex-wrap justify-end gap-2">
                <button type="button" disabled={saving} onClick={() => blocker.reset()} className="px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium disabled:opacity-50">Cancel</button>
                <button type="button" disabled={saving} onClick={() => blocker.proceed()} className="px-4 py-2 rounded-lg border border-[#dc2626] text-[#dc2626] bg-white text-sm font-medium disabled:opacity-50">Discard</button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    const ok = await handleSave();
                    // On failure stay put (error toast already shown) so
                    // the organizer can fix and retry.
                    if (ok) blocker.proceed(); else blocker.reset();
                  }}
                  className="px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Footer help */}
        <p className="mt-4 text-center text-xs text-[#999999]">
          Changes affect only future purchases. Already sold tickets are not modified.
        </p>
      </div>
    </div>
  );
};

export default TicketTierManagementPage;
