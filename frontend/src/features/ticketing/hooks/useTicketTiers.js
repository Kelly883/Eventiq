import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ticketingService } from '../services/ticketingService';
import { validateTicketTiers, MAX_TICKET_TIERS } from '../utils/ticketingErrors';

const clone = (v) => JSON.parse(JSON.stringify(v ?? []));

/**
 * PRD step 222 — ticket tier state: load/add/update/remove/save/reset
 * with dirty tracking and validation. saveTiers validates first, keeps
 * form data intact on failure, and clears dirty on success.
 * TicketTierManagementPage uses this hook for tiers/saved snapshot/
 * reset (its richer normalization + draft restore feed setTiers/
 * setInitialTiers); standalone callers get auto-load by eventId.
 */
export const useTicketTiers = (eventId, { autoLoad = true } = {}) => {
  const [tiers, setTiers] = useState([]);
  const [initialTiers, setInitialTiersState] = useState([]);
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(autoLoad);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const requestRef = useRef(0);

  const setInitialTiers = useCallback((next) => {
    setInitialTiersState(clone(next));
  }, []);

  const loadTiers = useCallback(async (id = eventId) => {
    const requestId = ++requestRef.current;
    if (!id) {
      setError('Missing event ID');
      setLoading(false);
      return null;
    }
    setLoading(true);
    setError(null);
    try {
      const { event: ev, tiers: t } = await ticketingService.getTicketTiers(id);
      // A slow response for a previous event must not overwrite the
      // tiers of the event now on screen.
      if (requestRef.current !== requestId) return null;
      setEvent(ev);
      setTiers(t);
      setInitialTiersState(clone(t));
      return t;
    } catch (err) {
      if (requestRef.current !== requestId) return null;
      setError(err?.response?.data?.message || err.message || 'Failed to load ticket tiers');
      throw err;
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    if (autoLoad) loadTiers().catch(() => {});
  }, [autoLoad, loadTiers]);

  const isDirty = useMemo(
    () => JSON.stringify(tiers) !== JSON.stringify(initialTiers),
    [tiers, initialTiers],
  );

  const addTier = useCallback((tier = {}) => {
    setTiers((prev) => (prev.length >= MAX_TICKET_TIERS ? prev : [...prev, {
      name: '', description: '', price: '', quantity: '', is_active: true,
      status: 'published', currency: 'NGN', tier_order: prev.length,
      sold_count: 0, min_purchase: 1, max_purchase: null,
      max_per_customer: null, early_bird_price: null,
      early_bird_end_date: '', tier_image_url: '',
      sales_start_date: '', sales_end_date: '', ...tier,
    }]));
  }, []);

  const updateTier = useCallback((index, tierData) => {
    setTiers((prev) => prev.map((t, i) => (i === index ? { ...t, ...tierData } : t)));
  }, []);

  const removeTier = useCallback((index) => {
    setTiers((prev) => prev.filter((_, i) => i !== index));
  }, []);

  /** Discard unsaved changes, back to the last saved/loaded snapshot. */
  const resetTiers = useCallback(() => {
    setTiers(clone(initialTiers));
    setFieldErrors({});
    setError(null);
  }, [initialTiers]);

  const validate = useCallback(() => {
    const errors = validateTicketTiers(tiers);
    setFieldErrors(errors);
    return errors;
  }, [tiers]);

  const saveTiers = useCallback(async (id = eventId, options = {}) => {
    const errors = validateTicketTiers(tiers);
    setFieldErrors(errors);
    if (Object.keys(errors).length) return false;
    setSaving(true);
    try {
      await ticketingService.updateTicketTiers(id, tiers, options);
      setInitialTiersState(clone(tiers));
      return true;
    } finally {
      setSaving(false);
    }
    // On failure the error propagates and tiers stay intact for retry.
  }, [eventId, tiers]);

  return {
    tiers, initialTiers, event, loading, saving, error, fieldErrors,
    isDirty, dirty: isDirty,
    loadTiers, addTier, updateTier, removeTier, saveTiers, resetTiers,
    validate, refresh: loadTiers, setTiers, setInitialTiers, setEvent,
    setFieldErrors,
  };
};
