import { NavLink } from 'react-router-dom';

const CHECK_IN_TABS = [
  { to: '/check-in', label: 'Scan / check-in', end: true },
  { to: '/check-in/search', label: 'Search' },
  { to: '/check-in/stats', label: 'Statistics' },
  { to: '/check-in/export', label: 'Export' },
  { to: '/check-in/history', label: 'History' },
  { to: '/check-in/bulk', label: 'Bulk' },
];

const CheckInNavigation = ({ eventId }) => {
  const withEventId = (path) => (eventId ? `${path}?eventId=${eventId}` : path);

  return (
    <nav aria-label="Check-in sections" className="flex flex-wrap gap-2 border-b border-slate-200 pb-4">
      {CHECK_IN_TABS.map(({ to, label, end }) => (
        <NavLink
          key={to}
          to={withEventId(to)}
          end={end}
          className={({ isActive }) =>
            `inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              isActive
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`
          }
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
};

export default CheckInNavigation;
