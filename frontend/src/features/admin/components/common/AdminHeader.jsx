import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import BrandLogo from '../../../common/components/BrandLogo';
import { getUserRoles } from '../../../../lib/authRoles';
/**
 * Admin chrome in the same header family as the attendee dashboard
 * (AttendeeLayout): a clean white top bar with the real BrandLogo on
 * the left at attendee size, "Admin" + current section beside it, and
 * the mobile menu toggle, notification bell and account menu on the
 * right. Global search (users/events/orders by ID or email — parent
 * routes it) and the labelled date range sit below the header in a
 * compact toolbar row, not inside a gradient band.
 * onDateRangeChange(startDate, endDate) per PRD.
 */
export const AdminHeader = ({ onSearch, onDateRangeChange, user, onLogout, searchValue, sectionLabel, mobileMenu, children, showDateRange = true }) => {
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
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-1.5 px-3 py-3 min-[480px]:gap-2 min-[480px]:px-4 sm:gap-4 sm:px-6">
          <div className="flex shrink-0 items-center gap-3">
            <Link to="/admin" className="flex min-h-[44px] shrink-0 items-center" aria-label="EventIQ admin home">
              {/* Real brand logo, same placement/size as AttendeeLayout. */}
              <BrandLogo className="block h-auto w-[86px] shrink-0 min-[480px]:w-[118px] lg:w-[160px]" />
            </Link>
            <span aria-hidden className="hidden h-8 w-px shrink-0 bg-slate-200 min-[480px]:block" />
            <span className="hidden min-w-0 leading-tight min-[480px]:block">
              <span className="block text-sm font-extrabold text-slate-900">Admin</span>
              {sectionLabel ? (
                <span className="block truncate text-xs font-semibold text-slate-500">{sectionLabel}</span>
              ) : null}
            </span>
          </div>
          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1 sm:gap-2">
            {/* Mobile admin-menu toggle (md:hidden inside the toggle
                itself), right side with bell + account like attendee. */}
            {mobileMenu}
            {children}
            <div className="relative shrink-0" ref={menuRef}>
              <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}
                className="flex min-h-[44px] min-w-[44px] max-w-full shrink-0 items-center truncate justify-center gap-2 rounded-xl border border-slate-200 bg-white px-2 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 min-[480px]:px-2.5 sm:px-3">
                <span aria-hidden className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                  {String(displayName).trim().charAt(0).toUpperCase() || 'A'}
                </span>
                <span className="hidden max-w-[5rem] truncate min-[480px]:block sm:max-w-[8rem]">{displayName}</span>
                <span aria-hidden className="hidden text-slate-400 min-[480px]:inline">▾</span>
              </button>
              {menuOpen && (
                <div role="menu" className="absolute right-0 z-30 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 text-slate-700 shadow-lg">
                  {/* My Profile is the account profile every signed-in
                      user has (/settings/account, same as the attendee
                      account menu). /my/profile is the organizer-only
                      public profile — linking admins there 403s anyone
                      without the organizer role, so it is a separate
                      item offered only to organizers. */}
                  <Link role="menuitem" to="/settings/account" className="flex min-h-[44px] items-center px-4 py-2.5 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>My Profile</Link>
                  {getUserRoles(user).includes('organizer') && (
                    <Link role="menuitem" to="/my/profile" className="flex min-h-[44px] items-center px-4 py-2.5 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Organizer Profile</Link>
                  )}
                  <Link role="menuitem" to="/admin/settings" className="flex min-h-[44px] items-center px-4 py-2.5 text-sm hover:bg-slate-50" onClick={() => setMenuOpen(false)}>Settings</Link>
                  {onLogout && (
                    <button role="menuitem" type="button" onClick={() => { setMenuOpen(false); onLogout(); }}
                      className="flex min-h-[44px] w-full items-center px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50">Log out</button>)}
                </div>)}
            </div>
          </div>
        </div>
      </header>
      {/* Compact toolbar below the header: search + date range. */}
      <div className="mx-auto max-w-7xl px-3 pt-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:gap-3">
          <form className="min-w-0 basis-full md:flex-1" role="search" onSubmit={(e) => { e.preventDefault(); onSearch?.(query.trim()); }}>
            <label className="mb-1 block text-xs font-semibold text-slate-600" htmlFor="admin-global-search">Search</label>
            <input id="admin-global-search" type="search" value={query} maxLength={100}
              aria-label="Search users, events or orders by ID or email"
              placeholder="Search users, events, orders by ID or email…"
              onChange={(e) => { setQuery(e.target.value); }}
              className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm" />
          </form>
          {showDateRange && (
          <>
          <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2 md:flex-none">
            <span aria-hidden className="w-full text-xs font-bold uppercase tracking-wider text-slate-500 sm:w-auto sm:pb-3">Date range</span>
            <div className="min-w-0 flex-1 sm:flex-none">
              <label className="mb-1 block text-xs font-semibold text-slate-600" htmlFor="admin-range-start">Start date</label>
              <input id="admin-range-start" type="date" value={range.start} aria-label="Start date"
                onChange={(e) => emitRange({ ...range, start: e.target.value })}
                className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:w-auto sm:text-sm" />
            </div>
            <span aria-hidden className="hidden pb-3 text-slate-400 sm:inline">–</span>
            <div className="min-w-0 flex-1 sm:flex-none">
              <label className="mb-1 block text-xs font-semibold text-slate-600" htmlFor="admin-range-end">End date</label>
              <input id="admin-range-end" type="date" value={range.end} aria-label="End date"
                aria-invalid={Boolean(range.start && range.end && range.end < range.start)}
                onChange={(e) => emitRange({ ...range, end: e.target.value })}
                className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:w-auto sm:text-sm" />
            </div>
          </div>
          {range.start && range.end && range.end < range.start && (
            <p role="alert" className="w-full text-sm font-medium text-red-700">
              End date must be on or after the start date.
            </p>
          )}
          </>
          )}
        </div>
      </div>
    </>);
};
export default AdminHeader;
