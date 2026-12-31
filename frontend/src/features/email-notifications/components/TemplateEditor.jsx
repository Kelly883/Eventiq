import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { EMAIL_TEMPLATE_TYPES } from './TemplateList';
import { useEditor, EditorContent } from '@tiptap/react';
import { templateEditorExtensions } from '../utils/tiptapConfig';

const ToolbarButton = ({ onClick, active, children, label }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    aria-pressed={active}
    className={`min-h-[44px] inline-flex items-center justify-center px-2.5 py-1.5 rounded text-sm font-medium ${
      active ? 'bg-indigo-100 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'
    }`}
  >
    {children}
  </button>
);

/**
 * Rich-text/MJML editor for admin email templates. Supports bold,
 * italic, links, lists, and MJML/HTML code blocks with syntax
 * highlighting (see tiptapConfig.js for extension setup).
 */
const isMjml = (value = '') => /<\s*mj(ml|-)/i.test(value);

const TemplateEditor = forwardRef(({ content = '', onChange, template = null, onFieldsChange, onSave, onSendTest, saving = false, saveDisabled = false }, ref) => {
  const [fields, setFields] = useState(() => ({ name: template?.name || '', type: template?.type || template?.key || '', subject: template?.subject || '' }));
  const [mode, setMode] = useState(() => (isMjml(content) ? 'mjml' : 'html'));
  const mjmlRef = useRef(null);
  const setField = (k, v) => {
    const next = { ...fields, [k]: v };
    setFields(next);
    setFieldErrors((prev) => ({ ...prev, [k]: '' }));
    onFieldsChange?.(next);
  };
  // PRD 303: inline validation — empty name/subject/body block the save
  // with a specific message under each field.
  const handleSaveClick = () => {
    const errors = {};
    if (!fields.name.trim()) errors.name = 'Template name is required.';
    if (!fields.subject.trim()) errors.subject = 'Subject is required.';
    if (!String(content || '').trim()) errors.body = 'Email body cannot be empty.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    onSave?.({ ...fields, content });
  };
  const [mjmlTooltipOpen, setMjmlTooltipOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  // Latched per mount (page keys this component by template id) so
  // deleting the <mjml> tag mid-edit does not flip editors.
  const mjml = mode === 'mjml';
  // Last value this editor emitted, so external selection changes sync in
  // without clobbering the caret on our own onUpdate round-trip.
  const emittedRef = useRef(null);

  const editor = useEditor({
    extensions: templateEditorExtensions,
    content: mjml ? '' : content,
    onUpdate: ({ editor }) => {
      const html = editor.getHTML();
      emittedRef.current = html;
      onChange?.(html);
    },
  });

  // Selection sync: useEditor only reads `content` on mount, so switching
  // templates previously left the previous template in the editor.
  useEffect(() => {
    if (!editor || mjml) return;
    if (content === emittedRef.current) return;
    if (editor.getHTML() !== content) {
      editor.commands.setContent(content || '', { emitUpdate: false });
    }
  }, [editor, content, mjml]);

  useImperativeHandle(ref, () => ({
    insertVariable: (variable) => {
      if (mjml) {
        const el = mjmlRef.current;
        const start = el?.selectionStart ?? content.length;
        const end = el?.selectionEnd ?? content.length;
        const next = content.slice(0, start) + variable + content.slice(end);
        emittedRef.current = next;
        onChange?.(next);
        requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + variable.length, start + variable.length); });
      } else if (editor) {
        editor.chain().focus().insertContent(variable).run();
      }
    },
  }), [mjml, content, editor, onChange]);

  const switchMode = (next) => {
    if (next === mode) return;
    if (next === 'html' && isMjml(content) && !window.confirm('Switching MJML to the HTML editor can strip MJML tags. Continue?')) return;
    setMode(next);
  };

  const formHeader = template ? (
    <div className="space-y-3 border-b border-slate-200 bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="template-name">Template name</label>
          <input id="template-name" value={fields.name} disabled={saving} aria-invalid={fieldErrors.name ? 'true' : undefined} onChange={(e) => setField('name', e.target.value)} className="min-h-[44px] w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:opacity-50" />
          {fieldErrors.name && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.name}</p>}</div>
        <div><label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="template-type">Type</label>
          <select id="template-type" value={fields.type} disabled={saving} onChange={(e) => setField('type', e.target.value)} className="min-h-[44px] w-full rounded-lg border border-slate-200 px-2 text-sm disabled:opacity-50">
            {[...new Set([fields.type, ...EMAIL_TEMPLATE_TYPES].filter(Boolean))].map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
          </select></div>
      </div>
      <div><label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="template-subject">Subject</label>
        <input id="template-subject" value={fields.subject} disabled={saving} aria-invalid={fieldErrors.subject ? 'true' : undefined} onChange={(e) => setField('subject', e.target.value)} className="min-h-[44px] w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:opacity-50" />
        {fieldErrors.subject && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.subject}</p>}
        {fieldErrors.body && <p role="alert" className="mt-1 text-xs text-red-600">{fieldErrors.body}</p>}</div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Editor mode">
        {['html', 'mjml'].map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => switchMode(m)} className={`min-h-[44px] inline-flex items-center justify-center rounded-lg px-3 text-sm font-medium ${mode === m ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{m.toUpperCase()} mode</button>
        ))}
        <span className="ml-auto flex flex-wrap gap-2">
          {onSendTest && <button type="button" onClick={onSendTest} disabled={saving} className="min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm font-medium disabled:opacity-50">Send Test Email</button>}
          {onSave && <button type="button" onClick={handleSaveClick} disabled={saving || saveDisabled} aria-busy={saving} className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white disabled:bg-slate-300">{saving ? 'Saving…' : 'Save Changes'}</button>}
        </span>
      </div>
    </div>
  ) : null;

  if (mjml) {
    // MJML source is edited verbatim: TipTap would strip unknown mj-*
    // tags and silently destroy the template on save.
    return (
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        {formHeader}
        <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600">
          MJML source (compiled to HTML by the server on save)
        </div>
        <label className="sr-only" htmlFor="template-mjml-source">MJML source</label>
        <textarea
          ref={mjmlRef}
          disabled={saving}
          id="template-mjml-source"
          value={content}
          onChange={(e) => { emittedRef.current = e.target.value; onChange?.(e.target.value); }}
          spellCheck={false}
          className="w-full min-h-[300px] p-4 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </div>
    );
  }

  if (!editor) return null;

  return (
    <div className="border border-slate-200 rounded-lg overflow-hidden">
      {formHeader}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 px-2 py-1.5">
        <ToolbarButton
          label="Bold"
          active={editor.isActive('bold')}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          B
        </ToolbarButton>
        <ToolbarButton
          label="Italic"
          active={editor.isActive('italic')}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          I
        </ToolbarButton>
        <ToolbarButton
          label="Bullet list"
          active={editor.isActive('bulletList')}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          • List
        </ToolbarButton>
        <ToolbarButton
          label="Ordered list"
          active={editor.isActive('orderedList')}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          1. List
        </ToolbarButton>
        <ToolbarButton
          label="Link"
          active={editor.isActive('link')}
          onClick={() => {
            const url = window.prompt('URL');
            if (url) editor.chain().focus().setLink({ href: url }).run();
          }}
        >
          Link
        </ToolbarButton>
        {/* MJML block button with explanation tooltip */}
        <div className="relative">
          <ToolbarButton
            label="MJML code block — click for help"
            active={editor.isActive('codeBlock')}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          >
            {'</>'} MJML
          </ToolbarButton>
          {/* Tooltip explaining MJML */}
          <div
            className="absolute bottom-full left-0 mb-2 w-64 max-w-[calc(100vw-3rem)] bg-slate-900 text-white text-xs rounded-lg shadow-lg p-3 z-50"
            style={{ display: mjmlTooltipOpen ? 'block' : 'none' }}
          >
            <p className="font-semibold mb-1">What is MJML?</p>
            <p className="leading-relaxed opacity-90">
              MJML (Mailjet Markup Language) is a responsive email standard that
              automatically renders correctly across email clients. Use the{' '}
              <code className="bg-slate-700 px-1 rounded">&lt;/&gt;</code> MJML
              button to insert a code block for custom email layouts. For plain
              rich-text content, use the formatting buttons above.
            </p>
            <button
              type="button"
              className="mt-2 inline-flex min-h-[44px] items-center text-indigo-300 hover:text-indigo-200 font-medium"
              onClick={() => setMjmlTooltipOpen(false)}
            >
              Got it
            </button>
            {/* Arrow */}
            <div className="absolute top-full left-3 -mt-px w-0 h-0 border-l-[6px] border-r-[6px] border-t-[6px] border-l-transparent border-r-transparent border-t-slate-900" />
          </div>
          {/* Info trigger */}
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center ml-1 text-slate-400 hover:text-indigo-500 cursor-help text-xs font-bold"
            onClick={() => setMjmlTooltipOpen((v) => !v)}
            aria-label="What is MJML?"
          >
            ?
          </button>
        </div>
      </div>
      <EditorContent editor={editor} className="prose max-w-none p-4 min-h-[300px]" />
    </div>
  );
});
TemplateEditor.displayName = 'TemplateEditor';

export default TemplateEditor;
