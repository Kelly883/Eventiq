import { useCallback, useMemo, useState } from 'react';

const EMPTY = { name: '', type: '', title: '', body: '', variables: [], is_active: true };
/** Controlled admin push-template form state with validation. */
export function useTemplateState(initial = EMPTY) {
  const [form, setForm] = useState(() => ({ ...EMPTY, ...initial }));
  const setField = useCallback((field, value) => setForm((f) => ({ ...f, [field]: value })), []);
  const reset = useCallback((next = EMPTY) => setForm({ ...EMPTY, ...next }), []);
  const errors = useMemo(() => {
    const e = {};
    if (!form.name?.trim()) e.name = 'Template name is required';
    if (!form.type?.trim()) e.type = 'Template type is required';
    if (!form.title?.trim()) e.title = 'Notification title is required';
    if (!form.body?.trim()) e.body = 'Notification body is required';
    return e;
  }, [form]);
  return { form, setForm, setField, reset, errors, isValid: Object.keys(errors).length === 0 };
}
export default useTemplateState;
