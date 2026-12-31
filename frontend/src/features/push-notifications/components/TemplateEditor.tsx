import React, { useRef, useState } from 'react';
export interface PushNotificationTemplate {
  id?: string | number; name?: string; type?: string; title?: string; body?: string;
  variables?: unknown; isActive?: boolean; is_active?: boolean;
}
export interface PushTemplateFormData { name: string; type: string; title: string; body: string; variables?: unknown; is_active: boolean; isActive: boolean; }
export interface TemplateEditorProps {
  template: PushNotificationTemplate | null;
  onSave: (data: PushTemplateFormData) => void;
  onCancel: () => void;
  loading?: boolean; error?: string | null;
}
export const PUSH_TEMPLATE_TYPES = ['order_confirmation', 'event_reminder', 'checkin_alert', 'promotional', 'custom'];
const VARIABLES = ['{{user.name}}', '{{user.email}}', '{{event.title}}', '{{event.date}}', '{{event.venue}}', '{{ticket.code}}', '{{order.id}}'];
export const TITLE_MAX = 65;
export const BODY_MAX = 178;

/** PRD 180 push template editor. No API calls — parent owns saving. */
export const TemplateEditor: React.FC<TemplateEditorProps> = ({ template, onSave, onCancel, loading = false, error = null }) => {
  const [form, setForm] = useState({
    name: template?.name || '', type: template?.type || 'order_confirmation',
    title: (template?.title || '').slice(0, TITLE_MAX), body: (template?.body || '').slice(0, BODY_MAX),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [focusField, setFocusField] = useState<'title' | 'body'>('body');
  const set = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const max = field === 'title' ? TITLE_MAX : field === 'body' ? BODY_MAX : undefined;
    setForm((p) => ({ ...p, [field]: max ? e.target.value.slice(0, max) : e.target.value }));
    setErrors((p) => ({ ...p, [field]: '' }));
  };
  const insertVariable = (variable: string) => {
    const field = focusField;
    const el = field === 'title' ? titleRef.current : bodyRef.current;
    const max = field === 'title' ? TITLE_MAX : BODY_MAX;
    const start = el?.selectionStart ?? form[field].length;
    const end = el?.selectionEnd ?? form[field].length;
    const next = (form[field].slice(0, start) + variable + form[field].slice(end)).slice(0, max);
    setForm((p) => ({ ...p, [field]: next }));
    requestAnimationFrame(() => el?.focus());
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = 'Template name is required';
    if (!form.type.trim()) next.type = 'Type is required';
    if (!form.title.trim()) next.title = 'Notification title is required';
    if (!form.body.trim()) next.body = 'Notification body is required';
    setErrors(next);
    if (Object.keys(next).length) return;
    const isActive = template?.isActive ?? template?.is_active ?? true;
    onSave({ name: form.name.trim(), type: form.type.trim(), title: form.title.trim(), body: form.body.trim(), variables: template?.variables, is_active: isActive, isActive });
  };
  const inputClass = (field: string) => `w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 ${errors[field] ? 'border-red-300' : 'border-slate-200'}`;
  return (
    <form onSubmit={submit} aria-busy={loading} className="grid gap-4 sm:grid-cols-[1fr_180px]">
      <div className="min-w-0 space-y-4">
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="push-template-name">Template Name</label>
          <input id="push-template-name" value={form.name} onChange={set('name')} disabled={loading} placeholder="e.g. Order Confirmation" className={inputClass('name')} />
          {errors.name && <p className="mt-1 text-xs text-red-600">{errors.name}</p>}
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="push-template-type">Type</label>
          <select id="push-template-type" value={form.type} onChange={set('type')} disabled={loading} className={inputClass('type')}>
            {[...new Set([form.type, ...PUSH_TEMPLATE_TYPES].filter(Boolean))].map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
          </select>
          {errors.type && <p className="mt-1 text-xs text-red-600">{errors.type}</p>}
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="push-template-title">Title</label>
          <input id="push-template-title" ref={titleRef} value={form.title} onChange={set('title')} onFocus={() => setFocusField('title')} disabled={loading} maxLength={TITLE_MAX} className={inputClass('title')} />
          <p className="mt-1 text-right text-xs text-slate-400" aria-live="polite">{form.title.length}/{TITLE_MAX}</p>
          {errors.title && <p className="mt-1 text-xs text-red-600">{errors.title}</p>}
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500" htmlFor="push-template-body">Body</label>
          <textarea id="push-template-body" ref={bodyRef} value={form.body} onChange={set('body')} onFocus={() => setFocusField('body')} disabled={loading} maxLength={BODY_MAX} rows={4} className={inputClass('body')} />
          <p className="mt-1 text-right text-xs text-slate-400" aria-live="polite">{form.body.length}/{BODY_MAX}</p>
          {errors.body && <p className="mt-1 text-xs text-red-600">{errors.body}</p>}
        </div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">Variables (read-only)</span>
          <pre aria-label="Template variables" className="max-h-28 overflow-auto rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{JSON.stringify(template?.variables ?? {}, null, 2)}</pre>
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" onClick={onCancel} disabled={loading} className="min-h-[44px] rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-600 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={loading} aria-busy={loading} className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-50">
            {loading ? 'Saving…' : template ? 'Save Changes' : 'Create Template'}
          </button>
        </div>
      </div>
      <aside aria-label="Available placeholder variables" className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Variables</h3>
        <div className="flex flex-wrap gap-2">
          {VARIABLES.map((v) => (
            <button key={v} type="button" disabled={loading} onClick={() => insertVariable(v)} aria-label={`Insert variable ${v}`}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2 text-xs font-mono text-indigo-700 disabled:opacity-50">{v}</button>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">Inserts into the last focused field ({focusField}).</p>
      </aside>
    </form>
  );
};
export default TemplateEditor;
