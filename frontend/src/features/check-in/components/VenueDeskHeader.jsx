import React, { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';

/**
 * Header for venue/check-in routes. The global site header is
 * suppressed on /venue and /check-in, which left door staff in a dead
 * end with no home link and no way to sign out on a shared device.
 */
const VenueDeskHeader = ({ eventId = null }) => {
  const { user, logout } = useAuthContext() || {};
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout?.();
    } finally {
      navigate('/login', { replace: true });
    }
  };

  const linkClass = ({ isActive }) =>
    `px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
      isActive ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  return (
    <header className="flex flex-wrap items-center gap-2 mb-6 pb-4 border-b border-slate-200">
      <Link to="/" className="font-extrabold text-slate-900 mr-2">
        EventIQ
      </Link>
      <nav aria-label="Venue" className="flex flex-wrap items-center gap-1">
        <NavLink to="/" end className={linkClass}>Home</NavLink>
        <NavLink to="/venue/events" className={linkClass}>Venue Events</NavLink>
        <NavLink
          to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'}
          className={linkClass}
        >
          Check-In
        </NavLink>
        <NavLink to="/venue/dashboard" className={linkClass}>Venue Dashboard</NavLink>
      </nav>
      <div className="ml-auto flex items-center gap-3">
        {user?.name && (
          <span className="text-sm text-slate-500 hidden sm:inline">{user.name}</span>
        )}
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
    </header>
  );
};

export default VenueDeskHeader;
