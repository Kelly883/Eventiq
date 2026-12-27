import React from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AttendeeBottomNav } from './AttendeeBottomNav';
import AccountDropdown from './dashboard/AccountDropdown';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import NotificationBell from '../../notifications/components/NotificationBell';
import CartNavLink from '../../checkout/components/CartNavLink';
import BrandLogo from '../../common/components/BrandLogo';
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
 * the account menu cover those destinations, and the slim top bar
 * keeps logo + cart + account/sign-in. This layout is the single
 * navigation system on its routes — App.jsx does not render its
 * header on /events* (or the other attendee routes), so the two
 * bars no longer stack with every destination duplicated.
 * Guests only see public destinations in the top row.
 */
const AttendeeLayout = ({ children }) => {
  const { t } = useTranslation();
  const { user } = useAuthContext();

  const roles = getUserRoles(user);
  const links = [
    ...(user ? [{ to: '/dashboard', label: t('nav.dashboard', { defaultValue: 'Dashboard' }), end: true }] : []),
    { to: '/events', label: t('nav.browseEvents', { defaultValue: 'Browse Events' }), end: true },
    { to: '/events/calendar', label: t('nav.calendar', { defaultValue: 'Calendar' }), end: true },
    { to: '/cart', label: 'Cart', end: true },
    ...(user ? [{ to: '/my-tickets', label: t('nav.myTickets', { defaultValue: 'My Tickets' }), end: false }] : []),
    ...(user ? [{ to: '/favorites', label: 'Favorites', end: false }] : []),
    ...(user ? [{ to: '/notifications', label: 'Notifications', end: false }] : []),
    // Multi-role users keep every dashboard they own: an organizer who
    // also works the door sees both entries, never just one.
    ...(roles.includes('organizer')
      ? [
          { to: '/dashboard/organizer', label: 'Organizer Dashboard', end: false },
          // PRD 246: direct route to the organizer's event list.
          { to: '/organizer/events', label: 'My Events', end: false },
          { to: '/organizer/events/create', label: 'Create event', end: false },
        ]
      : user
        ? [{ to: '/dashboard/become-organizer', label: 'Become an organizer', end: false }]
        : []),
    ...(roles.includes('venue_staff') || roles.includes('organizer') || roles.includes('admin')
      ? [
          { to: '/venue/dashboard', label: 'Venue Dashboard', end: false },
          { to: '/check-in', label: 'Check-In', end: false },
        ]
      : []),
    ...(roles.includes('admin') ? [{ to: '/admin', label: 'Admin', end: false }] : []),
    ...(user ? [{ to: '/settings', label: t('settings.title', { defaultValue: 'Settings' }), end: false }] : []),
  ];

  return (
    <div className="attendee-layout min-h-screen max-w-full overflow-x-clip flex flex-col bg-[#F7F8FA]">
      <header className="bg-white border-b border-slate-200">
        <div className="mx-auto max-w-7xl flex items-center justify-between gap-4 px-4 sm:px-6 py-3">
          <Link to="/" className="shrink-0" aria-label={t('nav.homeLabel', { defaultValue: 'EventIQ home' })}>
            <BrandLogo className="block h-auto w-[118px] lg:w-[160px]" />
          </Link>
          <nav aria-label={t('nav.dashboard', { defaultValue: 'Dashboard' })} className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto lg:flex">
            {links.map((link) => link.to === '/cart' ? (
              <CartNavLink
                key={link.to}
                className={({ isActive }) =>
                  `shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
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
                  `shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
                  }`
                }
              >
                {link.label}
              </NavLink>
            ))}
          </nav>
          <CartNavLink
            className={({ isActive }) =>
              `ml-auto whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors lg:hidden ${
                isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
              }`
            }
          />
          {user ? (
            <div className="flex shrink-0 items-center gap-1">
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
