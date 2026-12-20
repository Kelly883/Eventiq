import React, { useRef } from 'react';

/** Grid (list on mobile) of language options as a radiogroup with
 * arrow-key navigation; selection follows focus per radio pattern.
 * languages: [{ code, label (English), nativeLabel, flag }] */
export default function LanguageSelector({ languages = [], value, onChange, ariaLabel = 'Language' }) {
  const refs = useRef([]);
  const selectedIndex = Math.max(0, languages.findIndex((l) => l.code === value));

  const focusAndSelect = (index) => {
    const next = (index + languages.length) % languages.length;
    refs.current[next]?.focus();
    onChange?.(languages[next].code);
  };

  const onKeyDown = (event, index) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault(); focusAndSelect(index + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault(); focusAndSelect(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault(); focusAndSelect(0);
    } else if (event.key === 'End') {
      event.preventDefault(); focusAndSelect(languages.length - 1);
    }
  };

  return (
    <div role="radiogroup" aria-label={ariaLabel} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {languages.map((language, index) => {
        const selected = language.code === value;
        return (
          <button
            key={language.code}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === selectedIndex ? 0 : -1}
            onClick={() => onChange?.(language.code)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={`flex items-center gap-3 rounded-lg border px-3 py-2 text-left focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
              selected ? 'border-indigo-600 bg-indigo-50' : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            {language.flag && <span aria-hidden="true" className="text-lg">{language.flag}</span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-slate-900">
                {language.nativeLabel ?? language.label}
              </span>
              {language.nativeLabel && language.nativeLabel !== language.label && (
                <span className="block truncate text-xs text-slate-500">{language.label}</span>
              )}
            </span>
            {selected && <span aria-hidden="true" className="font-bold text-indigo-700">✓</span>}
          </button>
        );
      })}
    </div>
  );
}
