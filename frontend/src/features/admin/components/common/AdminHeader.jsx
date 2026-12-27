import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import BrandLogo from '../../../common/components/BrandLogo';
/**
 * Compact gradient admin chrome: EventIQ Admin brand + current
 * section, global search (users/events/orders by ID or email —
 * parent routes it), labelled date range, notification slot and
 * user menu. Replaces the tall plain white card + giant
 * "Admin Panel" heading that dominated phone screens.
 * onDateRangeChange(startDate, endDate) per PRD.
 */
export const AdminHeader = ({ onSearch, onDateRangeChange, user, onLogout, searchValue, sectionLabel, mobileMenu, children }) => {
  const [query, setQuery] = useState(searchValue ?? '');
  const [range, setRange] = useState({ start: '', end: '' });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    const onClick = (e) => { if (!menuRef.current?.contains(e.target)) setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onClick); };
  }, [menuOpen]);
  const emitRange = (next) => { setRange(next); onDateRangeChange?.(next.start, next.end); };
  const displayName = user?.name ?? user?.email ?? 'Admin';
  return (
    <header className="relative z-20 md:sticky md:top-2 overflow-visible rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-3 text-white shadow-lg shadow-indigo-200 sm:p-4">
      {/* Mobile admin-menu toggle: compact row at the top of the
          gradient band (md:hidden inside the toggle itself), so the
          menu is reachable before search/dates instead of sitting
          as a separate card below the header. */}
      {mobileMenu}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Link to="/admin" className="flex min-h-[44px] min-w-0 items-center gap-2.5 font-extrabold text-white" aria-label="EventIQ admin home">
          {/* Real brand logo (light variant on a white pill so its
              dark wordmark stays readable on the gradient). */}
          <span className="flex flex-shrink-0 items-center rounded-xl bg-white px-2 py-1 ring-1 ring-white/40">
            <BrandLogo variant="light" className="block h-7 w-auto sm:h-8" />
          </span>
          <span className="min-w-0 leading-tight">
            <span className="block truncate">EventIQ Admin</span>
            {sectionLabel ? (
              <span className="block truncate text-xs font-semibold text-white/80">{sectionLabel}</span>
            ) : null}
          </span>
        </Link>
        <form className="order-3 min-w-0 basis-full md:order-none md:flex-1" role="search" onSubmit={(e) => { e.preventDefault(); onSearch?.(query.trim()); }}>
          <label className="sr-only" htmlFor="admin-global-search">Search users, events or orders by ID or email</label>
          <input id="admin-global-search" type="search" value={query} maxLength={100}
            placeholder="Search users, events, orders by ID or email…"
            onChange={(e) => { setQuery(e.target.value); }}
            className="min-h-[44px] w-full rounded-xl border-0 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-white/70 sm:text-sm" />
        </form>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          {children}
          <div className="relative min-w-0 max-w-full" ref={menuRef}>
            <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}
              className="flex min-h-[44px] max-w-full items-center gap-2 truncate rounded-xl border border-white/30 bg-white/15 px-3 py-2 text-sm font-semibold text-white hover:bg-white/25">
              <span aria-hidden className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold text-indigo-700">
                {String(displayName).trim().charAt(0).toUpperCase() || 'A'}
              </span>
              <span className="max-w-[8rem] truncate">{displayName}</span>
              <span aria-hidden>▾</span>
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 z-30 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 text-slate-700 shadow-lg">
                <Link role="menuitem" to="/my/profile" className="block px-4 py-2.5 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Profile</Link>
                <Link role="menuitem" to="/admin/settings" className="block px-4 py-2.5 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Settings</Link>
                {onLogout && (
                  <button role="menuitem" type="button" onClick={() => { setMenuOpen(false); onLogout(); }}
                    className="block w-full px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50">Log out</button>)}
              </div>)}
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <span aria-hidden className="w-full text-xs font-bold uppercase tracking-wider text-white/80 sm:w-auto sm:pb-3">Date range</span>
        <div className="min-w-0 flex-1 sm:flex-none">
          <label className="mb-1 block text-xs font-semibold text-white/90" htmlFor="admin-range-start">Start date</label>
          <input id="admin-range-start" type="date" value={range.start} aria-label="Start date"
            onChange={(e) => emitRange({ ...range, start: e.target.value })}
            className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border-0 bg-white px-2 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-white/70 sm:w-auto sm:text-sm" />
        </div>
        <span aria-hidden className="hidden pb-3 text-white/70 sm:inline">–</span>
        <div className="min-w-0 flex-1 sm:flex-none">
          <label className="mb-1 block text-xs font-semibold text-white/90" htmlFor="admin-range-end">End date</label>
          <input id="admin-range-end" type="date" value={range.end} aria-label="End date"
            aria-invalid={Boolean(range.start && range.end && range.end < range.start)}
            onChange={(e) => emitRange({ ...range, end: e.target.value })}
            className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border-0 bg-white px-2 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-white/70 sm:w-auto sm:text-sm" />
        </div>
      </div>
    </header>);
};
export default AdminHeader;
