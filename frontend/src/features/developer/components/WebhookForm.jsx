import React, { useState } from 'react';

/** Create/edit webhook. onSubmit({url, description, subscribedEvents}).
 * Edit mode is component-supported; the backend has no update endpoint yet,
 * so the portal only wires create. */
export default function WebhookForm({ events = [], initial = {}, mode = 'create', submitting = false, onSubmit, onCancel }) {
  const [url, setUrl] = useState(initial.url ?? '');
  const [description, setDescription] = useState(initial.description ?? '');
  const [selected, setSelected] = useState(initial.subscribedEvents ?? ['order.created']);
  const [errors, setErrors] = useState({});
  const toggle = (e) => setSelected((p) => p.includes(e) ? p.filter((s) => s !== e) : [...p, e]);
  const submit = (ev) => {
    ev.preventDefault();
    const next = {};
    let parsed = null;
    try { parsed = new URL(url.trim()); } catch { /* invalid */ }
    if (!parsed || parsed.protocol !== 'https:') next.url = 'Enter a valid https URL — webhook endpoints must use https://.';
    if (!selected.length) next.events = 'Select at least one event.';
    setErrors(next);
    if (Object.keys(next).length) return;
    onSubmit?.({ url: url.trim(), description: description.trim() || null, subscribedEvents: selected });
  };
  return (
    <form onSubmit={submit} noValidate>
      <h3 className="text-lg font-bold text-slate-900">{mode === 'edit' ? 'Edit webhook' : 'Add webhook'}</h3>
      <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="webhook-url">Endpoint URL</label>
      <input id="webhook-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)}
        placeholder="https://example.com/hooks/eventiq" aria-invalid={Boolean(errors.url)}
        aria-describedby={errors.url ? 'webhook-url-error' : undefined}
        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none" />
      {errors.url && <p id="webhook-url-error" role="alert" className="mt-1 text-sm text-red-700">{errors.url}</p>}
      <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="webhook-description">Description (optional)</label>
      <input id="webhook-description" type="text" value={description} onChange={(e) => setDescription(e.target.value)}
        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none" />
      <fieldset className="mt-4">
        <legend className="text-sm font-semibold text-slate-700">Subscribe to events</legend>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {events.map((eventName) => (
            <label key={eventName} className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={selected.includes(eventName)} onChange={() => toggle(eventName)} />
              <span className="font-mono text-xs">{eventName}</span>
            </label>
          ))}
        </div>
        {errors.events && <p role="alert" className="mt-1 text-sm text-red-700">{errors.events}</p>}
      </fieldset>
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
        <button type="submit" disabled={submitting} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {submitting ? 'Saving…' : mode === 'edit' ? 'Update Webhook' : 'Create Webhook'}
        </button>
      </div>
    </form>
  );
}
