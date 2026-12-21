import React, { useEffect, useRef, useState } from 'react';
// Allowlist sanitizer (step 193): only formatting tags the editor can
// produce survive, with no attributes except safe http(s)/mailto links.
// Everything else is unwrapped (text kept) or dropped with contents
// (script/style/embeds), so stored descriptions can be rendered as
// HTML without XSS via on* handlers, style, svg, or javascript: URLs.
const ALLOWED_TAGS = new Set(['P','BR','STRONG','B','EM','I','U','S','UL','OL','LI','A','BLOCKQUOTE','H2','H3','H4','SPAN','DIV']);
const DROP_WITH_CONTENTS = new Set(['SCRIPT','IFRAME','OBJECT','EMBED','LINK','META','STYLE','FORM','SVG','MATH','TEMPLATE','NOSCRIPT','IMG','VIDEO','AUDIO','INPUT','BUTTON']);
export function sanitizeEditorHtml(html) {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') return String(html).replace(/<[^>]*>/g, '');
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  const walk = (node) => {
    Array.from(node.childNodes).forEach((child) => {
      if (child.nodeType !== 1) return;
      if (DROP_WITH_CONTENTS.has(child.tagName)) { child.remove(); return; }
      walk(child);
      if (!ALLOWED_TAGS.has(child.tagName)) {
        child.replaceWith(...Array.from(child.childNodes));
        return;
      }
      Array.from(child.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        const safeLink = child.tagName === 'A' && name === 'href'
          && /^(https?:\/\/|mailto:)/i.test(value);
        if (!safeLink) child.removeAttribute(attr.name);
      });
      if (child.tagName === 'A' && child.getAttribute('href')) {
        child.setAttribute('rel', 'noopener noreferrer');
      }
    });
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
const textLength = (html) => {
  if (!html) return 0;
  if (typeof DOMParser === 'undefined') return String(html).replace(/<[^>]*>/g, '').length;
  return new DOMParser().parseFromString(String(html), 'text/html').body.textContent.length;
};
/**
 * Description editor: bold/italic/underline, bullet + numbered lists, link.
 * Character count is real state (previously read from the ref during render
 * and never updated); external HTML is sanitized; own emitted values never
 * rewrite the DOM, so the caret does not jump while typing.
 */
const RichTextEditor = ({ value = '', onChange, onBlur, placeholder = 'Describe your event...', maxLength = 5000, disabled = false, id, error }) => {
  const editorRef = useRef(null); const lastEmittedRef = useRef(null);
  const [charCount, setCharCount] = useState(() => textLength(value));
  const [linkUrl, setLinkUrl] = useState(''); const [showLinkInput, setShowLinkInput] = useState(false);
  const overLimit = charCount > maxLength;
  useEffect(() => {
    const el = editorRef.current; if (!el) return;
    if (value !== lastEmittedRef.current && document.activeElement !== el) {
      el.innerHTML = sanitizeEditorHtml(value); setCharCount(el.textContent.length);
    }
  }, [value]);
  const emit = () => {
    const el = editorRef.current; if (!el) return;
    const html = el.innerHTML === '<br>' ? '' : sanitizeEditorHtml(el.innerHTML);
    lastEmittedRef.current = html; setCharCount(el.textContent.length); onChange?.(html);
  };
  const exec = (command, commandValue = null) => {
    if (disabled) return; editorRef.current?.focus();
    document.execCommand(command, false, commandValue); emit();
  };
  const applyLink = () => {
    const url = linkUrl.trim(); if (!url) return;
    exec('createLink', /^(https?:\/\/|mailto:)/i.test(url) ? url : `https://${url}`);
    setLinkUrl(''); setShowLinkInput(false);
  };
  const tools = [['bold','Bold',<strong key="b">B</strong>],['italic','Italic',<em key="i">I</em>],
    ['underline','Underline',<u key="u">U</u>],['insertUnorderedList','Bullet list','• List'],
    ['insertOrderedList','Numbered list','1. List']];
  return (
    <div className="rich-text-editor">
      <div className="rich-text-editor__toolbar" role="toolbar" aria-label="Formatting">
        {tools.map(([command, label, content]) => (
          <button key={command} type="button" onMouseDown={(e) => e.preventDefault()}
            onClick={() => exec(command)} className="rich-text-editor__tool" aria-label={label} disabled={disabled}>{content}</button>
        ))}
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setShowLinkInput((v) => !v)}
          className="rich-text-editor__tool" aria-label="Add link" aria-expanded={showLinkInput} disabled={disabled}>Link</button>
      </div>
      {showLinkInput && (
        <div className="rich-text-editor__link-row">
          <label htmlFor={id ? `${id}-link` : 'rich-text-link'}>Link URL</label>
          <input id={id ? `${id}-link` : 'rich-text-link'} type="url" value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') setShowLinkInput(false); }}
            placeholder="https://example.com" />
          <button type="button" onClick={applyLink} disabled={!linkUrl.trim()}>Apply link</button>
        </div>
      )}
      <div ref={editorRef} id={id} contentEditable={!disabled} suppressContentEditableWarning
        onInput={emit} onBlur={onBlur} data-placeholder={placeholder} className="rich-text-editor__content"
        role="textbox" aria-multiline="true" aria-label={placeholder}
        aria-invalid={overLimit || !!error || undefined}
        aria-describedby={id ? `${id}-count` : undefined} tabIndex={disabled ? -1 : 0} />
      <p id={id ? `${id}-count` : undefined} className="rich-text-editor__count" role={overLimit ? 'alert' : undefined}>
        {charCount}/{maxLength} characters{overLimit ? ` — ${charCount - maxLength} over the limit` : ''}
      </p>
      {error && <p className="rich-text-editor__error" role="alert">{error}</p>}
    </div>
  );
};
export default RichTextEditor;
