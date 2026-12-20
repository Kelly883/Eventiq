import React, { useState } from 'react';

/** Create API key. scopes: [{name,description}]; reservedScopes shown
 * disabled. onSubmit({name, scopes, expires_at?}) — expires_at is the
 * backend field name. */
export default function ApiKeyForm({ scopes = [], reservedScopes = [], submitting = false, onSubmit, onCancel }) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState(scopes[0] ? [scopes[0].name] : []);
  const [expiresAt, setExpiresAt] = useState('');
  const [errors, setErrors] = useState({});
  const toggle = (s) => setSelected((p) => p.includes(s) ? p.filter((x) => x !== s) : [...p, s]);
  const submit = (ev) => {
    ev.preventDefault();
    const next = {};
    if (!name.trim()) next.name = 'Give this key a name.';
    if (!selected.length) next.scopes = 'Select at least one scope.';
    if (expiresAt && new Date(expiresAt) <= new Date()) next.expiresAt = 'Expiry must be in the future.';
    setErrors(next);
    if (Object.keys(next).length) return;
    onSubmit?.({ name: name.trim(), scopes: selected, ...(expiresAt ? { expires_at: new Date(expiresAt).toISOString() } : {}) });
  };
  return (
    <form onSubmit={submit} noValidate>
      <h3 className="text-lg font-bold text-slate-900">Create API key</h3>
      <p className="mt-1 text-sm text-slate-500">The full key is shown only once after creation.</p>
      <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="api-key-name">Name</label>
      <input id="api-key-name" type="text" value={name} onChange={(e) => setName(e.target.value)}
        placeholder="e.g. Production server" aria-invalid={Boolean(errors.name)}
        aria-describedby={errors.name ? 'api-key-name-error' : undefined}
        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none" />
      {errors.name && <p id="api-key-name-error" role="alert" className="mt-1 text-sm text-red-700">{errors.name}</p>}
      <fieldset className="mt-4">
        <legend className="text-sm font-semibold text-slate-700">Scopes</legend>
        <div className="mt-2 space-y-2">
          {scopes.map(({ name: scopeName, description }) => (
            <label key={scopeName} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm ${selected.includes(scopeName) ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200'}`}>
              <input type="checkbox" checked={selected.includes(scopeName)} onChange={() => toggle(scopeName)} className="mt-0.5" />
              <span><span className="block font-mono text-slate-700">{scopeName}</span>
              {description && <span className="block text-xs text-slate-500">{description}</span>}</span>
            </label>
          ))}
          {reservedScopes.map((scopeName) => (
            <div key={scopeName} title="Not available yet — the Eventiq API is read-only today."
              className="flex cursor-not-allowed items-start gap-2 rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-sm opacity-60">
              <input type="checkbox" disabled className="mt-0.5" aria-label={`${scopeName} (coming soon)`} />
              <span><span className="block font-mono text-slate-500">{scopeName}</span>
              <span className="block text-xs text-slate-400">Coming soon</span></span>
            </div>
          ))}
        </div>
        {errors.scopes && <p role="alert" className="mt-1 text-sm text-red-700">{errors.scopes}</p>}
      </fieldset>
      <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="api-key-expires">Expires (optional)</label>
      <input id="api-key-expires" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)}
        aria-invalid={Boolean(errors.expiresAt)}
        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none" />
      {errors.expiresAt && <p role="alert" className="mt-1 text-sm text-red-700">{errors.expiresAt}</p>}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
        <button type="submit" disabled={submitting} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {submitting ? 'Creating…' : 'Create Key'}
        </button>
      </div>
    </form>
  );
}
