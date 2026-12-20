import React, { useRef } from 'react';

/** Tab bar (dropdown on mobile) + panels. tabs: [{id,label}], children
 * is a function (activeId) => panel, or panels keyed by tab id. */
export default function TabContainer({ tabs = [], activeTab, onChange, children, ariaLabel = 'Tabs' }) {
  const refs = useRef([]);
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTab));
  const onKeyDown = (e, index) => {
    let next = null;
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = tabs.length - 1;
    if (next !== null) { e.preventDefault(); refs.current[next]?.focus(); onChange?.(tabs[next].id); }
  };
  return (
    <div>
      <div className="sm:hidden">
        <label className="sr-only" htmlFor="tab-container-select">Choose section</label>
        <select id="tab-container-select" value={activeTab} onChange={(e) => onChange?.(e.target.value)}
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold">
          {tabs.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </div>
      <div role="tablist" aria-label={ariaLabel} className="hidden gap-2 border-b border-slate-200 sm:flex">
        {tabs.map((tab, i) => (
          <button key={tab.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab"
            id={`tab-${tab.id}`} aria-selected={activeTab === tab.id} aria-controls={`panel-${tab.id}`}
            tabIndex={i === activeIndex ? 0 : -1}
            onClick={() => onChange?.(tab.id)} onKeyDown={(e) => onKeyDown(e, i)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 ${activeTab === tab.id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${activeTab}`} aria-labelledby={`tab-${activeTab}`}>
        {typeof children === 'function' ? children(activeTab) : children}
      </div>
    </div>
  );
}
