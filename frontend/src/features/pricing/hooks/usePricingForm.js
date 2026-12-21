import { useCallback, useMemo, useRef, useState } from 'react';
import { validateWindowForm, buildTimelineData } from '../utils';

/**
 * PRD step 223 — pricing window form state + validation.
 * Validation mirrors the backend (validateWindowForm): name required,
 * start < end, end <= event end, price > 0, quantity limit > 0 when
 * set, no overlapping active window for the same tier.
 */
export function usePricingForm(initial, { existingWindows = [], editingId = null, eventEnd = null } = {}) {
  const [form, setForm] = useState(initial);
  const initialRef = useRef(initial);
  const [errors, setErrors] = useState({});

  const isDirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(initialRef.current),
    [form],
  );

  const setField = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  }, []);

  const handleChange = useCallback((field) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setField(field, value);
  }, [setField]);

  const validate = useCallback((candidate = form) => {
    const next = validateWindowForm(candidate, { existingWindows, editingId, eventEnd });
    setErrors(next);
    return next;
  }, [form, existingWindows, editingId, eventEnd]);

  const reset = useCallback((next = initialRef.current) => {
    initialRef.current = next;
    setForm(next);
    setErrors({});
  }, []);

  return { form, setForm, setField, handleChange, errors, setErrors, validate, reset, isDirty };
}

/**
 * PRD step 223 — timeline data: windows sorted by start with isActive,
 * daysUntilStart, daysUntilEnd, percentageComplete (+ plot geometry).
 */
export function useTimelineData(windows = [], eventDate = null, now = new Date()) {
  const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return useMemo(
    () => buildTimelineData(windows, eventDate, new Date(nowTime)),
    [windows, eventDate, nowTime],
  );
}

export default usePricingForm;
