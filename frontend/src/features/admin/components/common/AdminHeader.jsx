import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
/**
 * Sticky admin header: logo, global search (users/events/orders by ID
 * or email — parent routes it), date range, user menu.
 * onDateRangeChange(startDate, endDate) per PRD; legacy object shape
 * also emitted via second arg compatibility in handler below.
 */
export const AdminHeader = ({ onSearch, onDateRangeChange, user, onLogout, searchValue }) => {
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
  return (
    <header className="sticky top-0 z-20 flex flex-col gap-3 rounded-lg bg-white p-4 shadow md:flex-row md:items-center">
      <Link to="/admin" className="flex min-h-[44px] items-center gap-2 font-extrabold text-slate-900" aria-label="Eventiq admin home">
        <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">E</span>
        Eventiq Admin
      </Link>
      <form className="min-w-0 flex-1" role="search" onSubmit={(e) => { e.preventDefault(); onSearch?.(query.trim()); }}>
        <label className="sr-only" htmlFor="admin-global-search">Search users, events or orders by ID or email</label>
        <input id="admin-global-search" type="search" value={query} maxLength={100}
          placeholder="Search users, events, orders by ID or email…"
          onChange={(e) => { setQuery(e.target.value); }}
          className="min-h-[44px] w-full rounded border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="admin-range-start">Start date</label>
        <input id="admin-range-start" type="date" value={range.start} aria-label="Start date"
          onChange={(e) => emitRange({ ...range, start: e.target.value })}
          className="min-h-[44px] min-w-0 max-w-full flex-1 rounded border px-2 py-2 text-sm sm:flex-none" />
        <span aria-hidden className="text-slate-400">–</span>
        <label className="sr-only" htmlFor="admin-range-end">End date</label>
        <input id="admin-range-end" type="date" value={range.end} aria-label="End date"
          aria-invalid={Boolean(range.start && range.end && range.end < range.start)}
          onChange={(e) => emitRange({ ...range, end: e.target.value })}
          className="min-h-[44px] min-w-0 max-w-full flex-1 rounded border px-2 py-2 text-sm sm:flex-none" />
      </div>
      <div className="relative min-w-0 max-w-full" ref={menuRef}>
        <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}
          className="min-h-[44px] max-w-full truncate rounded-lg border px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          {user?.name ?? user?.email ?? 'Admin'} ▾
        </button>
        {menuOpen && (
          <div role="menu" className="absolute right-0 z-30 mt-1 w-48 rounded-lg border bg-white py-1 shadow-lg">
            <Link role="menuitem" to="/my/profile" className="block px-4 py-2 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Profile</Link>
            <Link role="menuitem" to="/admin/settings" className="block px-4 py-2 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Settings</Link>
            {onLogout && (
              <button role="menuitem" type="button" onClick={() => { setMenuOpen(false); onLogout(); }}
                className="block w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50">Log out</button>)}
          </div>)}
      </div>
    </header>);
};
export default AdminHeader;
