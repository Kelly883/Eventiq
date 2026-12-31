import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from './dashboard/Icon';
import '../dashboard.css';

/**
 * Shared bottom navigation used across every attendee dashboard page.
 *
 * - Fixed to the bottom of the viewport (all screen sizes).
 * - Highlights the current page in indigo (the attendee design
 *   family used by the top nav and dashboard hero).
 * - Inactive items use a muted gray color.
 * - Items: Home, Browse, Tickets, Calendar, Settings.
 */
const signedInItems = [
  { to: '/dashboard', labelKey: 'nav.home', label: 'Home', icon: 'layout', end: true },
  { to: '/events', labelKey: 'nav.browse', label: 'Browse', icon: 'browse', end: true },
  { to: '/my-tickets', labelKey: 'nav.tickets', label: 'Tickets', icon: 'ticket', end: false },
  { to: '/events/calendar', labelKey: 'nav.calendar', label: 'Calendar', icon: 'calendar', end: false },
  { to: '/settings', labelKey: 'settings.title', label: 'Settings', icon: 'settings', end: false },
];

// Guests get only public destinations — Home/Tickets/Settings are
// protected and bounced guests to login (top nav already filtered
// these; the bottom nav did not). No Sign-in tab: the slim top bar
// already carries the single Sign in and Cart. `user === undefined` (standalone
// render, no layout) keeps the signed-in set for back-compat.
const guestItems = [
  { to: '/', labelKey: 'nav.home', label: 'Home', icon: 'home', end: true },
  { to: '/events', labelKey: 'nav.browse', label: 'Browse', icon: 'browse', end: true },
  { to: '/events/calendar', labelKey: 'nav.calendar', label: 'Calendar', icon: 'calendar', end: false },
];

// Routes that belong to a tab without living under its path.
const TAB_ALIASES = { '/my-tickets': ['/offline-tickets'] };

export const AttendeeBottomNav = ({ user } = {}) => {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const items = user === null ? guestItems : signedInItems;
  const isTabActive = (item) => {
    if ((TAB_ALIASES[item.to] || []).some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true;
    if (item.to === '/events') return pathname === '/events' || (pathname.startsWith('/events/') && !pathname.startsWith('/events/calendar'));
    return item.end ? pathname === item.to : pathname === item.to || pathname.startsWith(`${item.to}/`);
  };
  return (
  <nav className="attendee-bottom-nav" aria-label="Attendee navigation">
    {items.map((item) => {
      const isActive = isTabActive(item);
      return (
      <Link
        key={item.to}
        to={item.to}
        aria-current={isActive ? 'page' : undefined}
        className={`attendee-nav-item ${isActive ? 'active' : ''}`}
      >
        <>
            <span className={`attendee-nav-item-icon ${isActive ? 'active' : ''}`}>
              <Icon
                name={item.icon}
                size={20}
                strokeWidth={2}
                className={isActive ? 'text-white' : 'text-[#6B7280]'}
              />
            </span>
            <span className={`attendee-nav-item-label ${isActive ? 'active' : ''}`}>
              {t(item.labelKey, { defaultValue: item.label })}
            </span>
        </>
      </Link>
      );
    })}
  </nav>
  );
};

export default AttendeeBottomNav;
