import React from 'react';
import { NavLink, Outlet, Link } from 'react-router-dom';

const organizerSettingsNavItems = [
  {
    to: '/organizer/settings',
    label: 'Overview',
    icon: 'settings',
    description: 'All organizer settings sections',
    end: true,
  },
  {
    to: '/organizer/settings/payments',
    label: 'Payment Settings',
    icon: 'card',
    description: 'Gateway status, subaccounts, and payout methods',
  },
];


const NavIcon = ({ name }) => {
  const paths = {
    card: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>,
    payout: <><path d="M12 3v12m0 0 4-4m-4 4-4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? paths.card}
    </svg>
  );
};

const OrganizerSettingsLayout = () => {
  // Inner shell only: DashboardLayout (App.jsx route) provides the
  // logo header, sidebar/drawer and bottom nav. This layout keeps
  // the page title and the settings section tabs — a second
  // full-page wrapper/sidebar here would squeeze the content
  // between two sidebars on tablet widths.
  return (
    <div className="py-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
          Organizer Settings
        </h1>
        <p className="mt-2 text-sm text-slate-500">
          Manage your seller account, payments, and payout preferences.
        </p>
      </div>

      <nav
        className="mb-6 flex flex-wrap items-center gap-2"
        aria-label="Organizer settings"
      >
        {organizerSettingsNavItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={Boolean(item.end)}
            title={item.description}
            className={({ isActive }) =>
              `inline-flex min-h-11 items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition-colors ${
                isActive
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
              }`
            }
          >
            <NavIcon name={item.icon} />
            {item.label}
          </NavLink>
        ))}
        <span className="ml-auto flex flex-wrap items-center gap-x-4">
          <Link
            to="/organizer/payouts"
            className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors"
          >
            <NavIcon name="payout" /> View Payouts →
          </Link>
          <Link
            to="/settings"
            className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-slate-400 hover:text-slate-700 transition-colors"
          >
            <NavIcon name="settings" /> Account Settings →
          </Link>
        </span>
      </nav>

      <Outlet />
    </div>
  );
};

export default OrganizerSettingsLayout;
