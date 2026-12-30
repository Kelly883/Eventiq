import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../../auth/context/AuthContext';
import { getUserRoles } from '../../../../lib/authRoles';
import Icon from './Icon';

const AccountDropdown = () => {
  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const loggingOutRef = useRef(false);
  const { user, logout } = useAuthContext();
  const navigate = useNavigate();
  const containerRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    if (open) {
      const handleEscape = (e) => { if (e.key === 'Escape') setOpen(false); };
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleEscape);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('keydown', handleEscape);
      };
    }
  }, [open]);

  if (!user) return null;

  const initials = user.name
    ? user.name.trim().charAt(0).toUpperCase()
    : user.email?.charAt(0).toUpperCase() || 'U';

  const handleLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    setLoggingOut(true);
    setOpen(false);
    try {
      await logout();
    } finally {
      navigate('/login', { replace: true });
    }
  };

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="dashboard-account-btn"
        onClick={() => setOpen((v) => !v)}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {(user.avatar_url || user.avatarUrl) ? (
          <img
            src={user.avatar_url || user.avatarUrl}
            alt=""
            className="dashboard-account-avatar"
            style={{ objectFit: 'cover' }}
          />
        ) : (
          <span className="dashboard-account-avatar" aria-hidden="true">
            {initials}
          </span>
        )}
        <span className="dashboard-account-name">{user.name || 'Account'}</span>
        <Icon name={open ? 'chevron-down' : 'chevron-down'} size={16} />
      </button>

      {open && (
        <div className="dashboard-account-menu" role="menu">
          <div className="dashboard-account-menu-header">
            <div className="dashboard-account-menu-name">{user.name || 'User'}</div>
            <div className="dashboard-account-menu-email">{user.email}</div>
          </div>
          {/* Account/profile is for every signed-in user, not only
              organizers — attendees previously had no profile page. */}
          <Link
            to="/settings/account"
            className="dashboard-account-menu-item"
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            <Icon name="user" size={18} />
            My Profile
          </Link>
          {!getUserRoles(user).includes('organizer') && (
            <Link
              to="/dashboard/become-organizer"
              className="dashboard-account-menu-item"
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              <Icon name="sparkle" size={18} />
              Become an organizer
            </Link>
          )}
          {getUserRoles(user).includes('organizer') && (
            <>
              <Link
                to="/organizer/events/create"
                className="dashboard-account-menu-item"
                onClick={() => setOpen(false)}
                role="menuitem"
              >
                <Icon name="plus" size={18} />
                Create event
              </Link>
              <Link
                to="/organizer/events"
                className="dashboard-account-menu-item"
                onClick={() => setOpen(false)}
                role="menuitem"
              >
                <Icon name="ticket" size={18} />
                My Events
              </Link>
              <Link
                to="/my/profile"
                className="dashboard-account-menu-item"
                onClick={() => setOpen(false)}
                role="menuitem"
              >
                <Icon name="users" size={18} />
                Organizer Profile
              </Link>
              <Link
                to="/dashboard/organizer"
                className="dashboard-account-menu-item"
                onClick={() => setOpen(false)}
                role="menuitem"
              >
                <Icon name="layout" size={18} />
                Organizer Dashboard
              </Link>
            </>
          )}
          <Link
            to="/notifications"
            className="dashboard-account-menu-item"
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            <Icon name="bell" size={18} />
            Notifications
          </Link>
          <Link
            to="/favorites"
            className="dashboard-account-menu-item"
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            <Icon name="heart" size={18} />
            Favorites
          </Link>
          {(getUserRoles(user).includes('venue_staff') ||
            getUserRoles(user).includes('organizer') ||
            getUserRoles(user).includes('admin')) && (
            <Link
              to="/venue/dashboard"
              className="dashboard-account-menu-item"
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              <Icon name="building" size={18} />
              Venue Dashboard
            </Link>
          )}
          {(getUserRoles(user).includes('venue_staff') ||
            getUserRoles(user).includes('organizer') ||
            getUserRoles(user).includes('admin')) && (
            <Link
              to="/check-in"
              className="dashboard-account-menu-item"
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              <Icon name="ticket" size={18} />
              Check-In
            </Link>
          )}
          {getUserRoles(user).includes('admin') && (
            <Link
              to="/admin"
              className="dashboard-account-menu-item"
              onClick={() => setOpen(false)}
              role="menuitem"
            >
              <Icon name="shield" size={18} />
              Admin
            </Link>
          )}
          <Link
            to="/settings"
            className="dashboard-account-menu-item"
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            <Icon name="settings" size={18} />
            Settings
          </Link>
          <Link
            to="/my-tickets"
            className="dashboard-account-menu-item"
            onClick={() => setOpen(false)}
            role="menuitem"
          >
            <Icon name="ticket" size={18} />
            My Tickets
          </Link>
          <div className="dashboard-account-menu-divider" />
          <button
            type="button"
            className="dashboard-account-menu-item danger"
            onClick={handleLogout}
            disabled={loggingOut}
            aria-busy={loggingOut}
            role="menuitem"
          >
            <Icon name="logout" size={18} />
            {loggingOut ? 'Signing out…' : 'Sign Out'}
          </button>
        </div>
      )}
    </div>
  );
};

export default AccountDropdown;
