import React from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AttendeeBottomNav } from './AttendeeBottomNav';
import AccountDropdown from './dashboard/AccountDropdown';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import NotificationBell from '../../notifications/components/NotificationBell';
import CartNavLink from '../../checkout/components/CartNavLink';
import BrandLogo from '../../common/components/BrandLogo';
import '../dashboard.css';

// Prefetch the lazy route chunk on hover/focus so page transitions
// don't wait on a cold chunk download after the click.
const PREFETCH = {
  '/dashboard': () => import('../pages/UserDashboardPage'),
  '/events': () => import('../../events/pages/EventBrowsePage'),
  '/events/calendar': () => import('../../events-calendar/pages/EventCalendarPage'),
  '/my-tickets': () => import('../../tickets/components/MyTicketsLayout'),
  '/favorites': () => import('../../favorites/FavoritesPage'),
};
const prefetched = new Set();
const prefetchRoute = (to) => {
  if (!PREFETCH[to] || prefetched.has(to)) return;
  prefetched.add(to);
  PREFETCH[to]().catch(() => prefetched.delete(to));
};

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
  const { user, loading: authLoading } = useAuthContext();
  const { pathname } = useLocation();
  // Browse stays highlighted on event detail/category pages, but
  // not on Calendar (both would light up with a plain prefix match).
  const isLinkActive = (link, isActive) =>
    link.to === '/events'
      ? pathname === '/events' || (pathname.startsWith('/events/') && !pathname.startsWith('/events/calendar'))
      : link.to === '/my-tickets'
        ? isActive || pathname.startsWith('/offline-tickets')
        : isActive;

  const roles = getUserRoles(user);
  const links = [
    ...(user ? [{ to: '/dashboard', label: t('nav.dashboard', { defaultValue: 'Dashboard' }), end: true }] : []),
    { to: '/events', label: t('nav.browseEvents', { defaultValue: 'Browse Events' }), end: true },
    { to: '/events/calendar', label: t('nav.calendar', { defaultValue: 'Calendar' }), end: true },
    ...(user ? [{ to: '/my-tickets', label: t('nav.myTickets', { defaultValue: 'My Tickets' }), end: false }] : []),
    ...(user ? [{ to: '/favorites', label: 'Favorites', end: false }] : []),
    // Multi-role users keep every dashboard they own: an organizer who
    // also works the door sees both entries, never just one.
    // Secondary destinations (Cart, Notifications, Settings, My Events,
    // Create event, Check-In, Become an organizer) live in the header
    // actions / account menu — listing them here overflowed the bar
    // even at 1920px for multi-role users.
    ...(roles.includes('organizer')
      ? [{ to: '/dashboard/organizer', label: 'Organizer Dashboard', end: false }]
      : []),
    ...(roles.includes('venue_staff') || roles.includes('organizer') || roles.includes('admin')
      ? [{ to: '/venue/dashboard', label: 'Venue Dashboard', end: false }]
      : []),
    ...(roles.includes('admin') ? [{ to: '/admin', label: 'Admin', end: false }] : []),
  ];

  return (
    <div className="attendee-layout min-h-screen max-w-full overflow-x-clip flex flex-col bg-[#F7F8FA]">
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
        <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between gap-2 px-3 py-3 sm:gap-4 sm:px-6">
          <Link to="/" className="shrink-0" aria-label={t('nav.homeLabel', { defaultValue: 'EventIQ home' })}>
            <BrandLogo className="block h-auto w-[96px] sm:w-[118px] lg:w-[160px]" />
          </Link>
          <nav aria-label={t('nav.dashboard', { defaultValue: 'Dashboard' })} className="hidden min-w-0 flex-1 items-center justify-center gap-1 lg:flex">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.end}
                onMouseEnter={() => prefetchRoute(link.to)}
                onFocus={() => prefetchRoute(link.to)}
                className={({ isActive }) =>
                  `inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isLinkActive(link, isActive) ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
                  }`
                }
              >
                {link.label}
              </NavLink>
            ))}
          </nav>
          <CartNavLink
            showLabel
            className={({ isActive }) =>
              `ml-auto inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-lg px-2 py-2 text-sm font-medium transition-colors sm:px-3 ${
                isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-100'
              }`
            }
          />
          {authLoading && !user ? (
            // Auth unresolved: reserve the account slot instead of
            // flashing "Sign in" at a signed-in user, then swapping.
            <span aria-hidden="true" className="h-9 w-24 shrink-0 animate-pulse rounded-lg bg-slate-100" />
          ) : user ? (
            <div className="flex shrink-0 items-center gap-1">
              <NotificationBell />
              <AccountDropdown />
            </div>
          ) : (
            <Link
              to="/login"
              className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-lg px-3 py-2 text-sm font-semibold text-indigo-600 hover:bg-indigo-50"
            >
              {t('common.login', { defaultValue: 'Sign in' })}
            </Link>
          )}
        </div>
      </header>
      <main className="min-w-0 max-w-full flex-1 overflow-x-clip pb-24 md:pb-0">{children}</main>
      <AttendeeBottomNav user={authLoading && !user ? null : user} />
    </div>
  );
};

export default AttendeeLayout;
