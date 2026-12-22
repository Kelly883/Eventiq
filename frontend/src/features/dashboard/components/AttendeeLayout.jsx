import React from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AttendeeBottomNav } from './AttendeeBottomNav';
import AccountDropdown from './dashboard/AccountDropdown';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import NotificationBell from '../../notifications/components/NotificationBell';
import CartNavLink from '../../checkout/components/CartNavLink';
import '../dashboard.css';

/**
 * Shared layout for every attendee page (dashboard, browse, tickets,
 * settings).
 *
 * - Top bar with section links and the account menu (My Profile,
 *   Settings, My Tickets, Sign out) for every signed-in user. This is
 *   the only navigation on desktop — the bottom nav is mobile-only —
 *   and previously /dashboard and /settings had no sign-out at all.
 * - Bottom navigation on mobile.
 * - Bottom padding so content is not hidden behind the fixed nav.
 *
 * Mobile: the section-link row is desktop-only (it clipped to
 * "Dashboard / Browse Events / C…" on phones); the bottom nav plus
 * the account menu cover those destinations. On /events* the app
 * header (logo + Cart + hamburger) also renders, so this top bar is
 * hidden entirely on mobile there instead of stacking a third nav.
 */
const AttendeeLayout = ({ children }) => {
  const { t } = useTranslation();
  const { user } = useAuthContext();
  const { pathname } = useLocation();
  // Routes where App.jsx also renders its header above this layout.
  const hasAppHeader = pathname === '/events' || pathname.startsWith('/events/');

  const roles = getUserRoles(user);
  const links = [
    { to: '/dashboard', label: t('nav.dashboard', { defaultValue: 'Dashboard' }), end: true },
    { to: '/events', label: t('nav.browseEvents', { defaultValue: 'Browse Events' }), end: true },
    { to: '/events/calendar', label: t('nav.calendar', { defaultValue: 'Calendar' }), end: true },
    { to: '/cart', label: 'Cart', end: true },
    { to: '/my-tickets', label: t('nav.myTickets', { defaultValue: 'My Tickets' }), end: false },
    ...(user ? [{ to: '/favorites', label: 'Favorites', end: false }] : []),
    ...(user ? [{ to: '/notifications', label: 'Notifications', end: false }] : []),
    // Multi-role users keep every dashboard they own: an organizer who
    // also works the door sees both entries, never just one.
    ...(roles.includes('organizer')
      ? [
          { to: '/dashboard/organizer', label: 'Organizer Dashboard', end: false },
          // PRD 246: direct route to the organizer's event list.
          { to: '/organizer/events', label: 'My Events', end: false },
        ]
      : []),
    ...(roles.includes('venue_staff') || roles.includes('organizer') || roles.includes('admin')
      ? [
          { to: '/venue/dashboard', label: 'Venue Dashboard', end: false },
          { to: '/check-in', label: 'Check-In', end: false },
        ]
      : []),
    ...(roles.includes('admin') ? [{ to: '/admin', label: 'Admin', end: false }] : []),
    { to: '/settings', label: t('settings.title', { defaultValue: 'Settings' }), end: false },
  ];

  return (
    <div className="attendee-layout min-h-screen max-w-full overflow-x-clip flex flex-col bg-[#F7F8FA]">
      <header className={`${hasAppHeader ? 'hidden md:block ' : ''}bg-white border-b border-slate-200`}>
        <div className="mx-auto max-w-7xl flex items-center justify-between gap-4 px-4 sm:px-6 py-3">
          <nav aria-label={t('nav.dashboard', { defaultValue: 'Dashboard' })} className="hidden min-w-0 flex-1 items-center gap-1 md:flex">
            {links.map((link) => link.to === '/cart' ? (
              <CartNavLink
                key={link.to}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
                  }`
                }
              />
            ) : (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.end}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
                  }`
                }
              >
                {link.label}
              </NavLink>
            ))}
          </nav>
          {user ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <NotificationBell />
              <AccountDropdown />
            </div>
          ) : (
            <Link
              to="/login"
              className="ml-auto shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold text-indigo-600 hover:bg-indigo-50"
            >
              {t('common.login', { defaultValue: 'Sign in' })}
            </Link>
          )}
        </div>
      </header>
      <main className="min-w-0 max-w-full flex-1 overflow-x-clip pb-24">{children}</main>
      <AttendeeBottomNav />
    </div>
  );
};

export default AttendeeLayout;
