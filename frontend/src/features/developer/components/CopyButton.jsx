import React, { useEffect, useRef, useState } from 'react';
import { showToast } from '../../../lib/api';

/** Copies text; shows transient 'Copied!' state, honest failure toast. */
export default function CopyButton({ text, label = 'Copy', ariaLabel }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast('Copy failed', 'Your browser blocked clipboard access. Copy it manually.', 'warning');
    }
  };
  return (
    <button type="button" onClick={copy} aria-label={ariaLabel ?? label}
      className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500">
      <span aria-live="polite">{copied ? 'Copied!' : label}</span>
    </button>
  );
}
