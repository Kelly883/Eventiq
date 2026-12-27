import React from 'react';
import { NavLink } from 'react-router-dom';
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
const items = [
  { to: '/dashboard', labelKey: 'nav.home', label: 'Home', icon: 'layout', end: true },
  { to: '/events', labelKey: 'nav.browse', label: 'Browse', icon: 'browse', end: true },
  { to: '/my-tickets', labelKey: 'nav.tickets', label: 'Tickets', icon: 'ticket', end: false },
  { to: '/events/calendar', labelKey: 'nav.calendar', label: 'Calendar', icon: 'calendar', end: false },
  { to: '/settings', labelKey: 'settings.title', label: 'Settings', icon: 'settings', end: false },
];

export const AttendeeBottomNav = () => {
  const { t } = useTranslation();
  return (
  <nav className="attendee-bottom-nav" aria-label="Attendee navigation">
    {items.map((item) => (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        className={({ isActive }) => `attendee-nav-item ${isActive ? 'active' : ''}`}
      >
        {({ isActive }) => (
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
        )}
      </NavLink>
    ))}
  </nav>
  );
};

export default AttendeeBottomNav;
