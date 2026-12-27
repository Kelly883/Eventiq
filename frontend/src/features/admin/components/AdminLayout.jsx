import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { isAdminUser } from '../../../lib/authRoles';
import NotificationBell from '../../notifications/components/NotificationBell';
import { AdminHeader } from './common/AdminHeader';
import { fraudApi } from '../../fraud/services/fraudApi';

const adminNavItems = [
  { to: '/admin', label: 'Dashboard', icon: '📊', description: 'Platform overview & delivery status', group: 'management' },
  { to: '/admin/users', label: 'Users', icon: '👥', description: 'Platform user management', group: 'management' },
  { to: '/admin/organizers', label: 'Organizers', icon: '🎟️', description: 'Organizer verification and fraud holds', group: 'management' },
  { to: '/admin/events', label: 'Events', icon: '📅', description: 'Platform event moderation and management', group: 'management' },
  { to: '/admin/payments', label: 'Payments', icon: '💳', description: 'Payment reconciliation', group: 'management' },
  { to: '/admin/roles', label: 'Roles', icon: '🛡️', description: 'Manage admin roles and permissions', group: 'management' },
  { to: '/admin/approvals', label: 'Pending Approvals', icon: '✅', description: 'Second-admin approval for role and access requests', group: 'management' },
  { to: '/admin/fraud/dashboard', label: 'Fraud Detection', icon: '🕵️', description: 'Monitor flagged transactions', group: 'management' },
  { to: '/admin/delivery/dashboard', label: 'Delivery', icon: '📦', description: 'Ticket delivery management', group: 'management' },
  { to: '/admin/analytics', label: 'Analytics', icon: '📈', description: 'Platform-wide analytics', group: 'management' },
  { to: '/admin/compliance/audit-logs', label: 'Audit Logs', icon: '📋', description: 'Platform audit trail and activity logs', group: 'compliance' },
  { to: '/admin/compliance/reports', label: 'Compliance Reports', icon: '📄', description: 'Generated compliance reports and exports', group: 'compliance' },
  { to: '/admin/settlements/dashboard', label: 'Settlements', icon: '📊', description: 'Platform-wide financial overview across all events and organizers.', group: 'management' },
  {
    to: '/admin/settings',
    label: 'Settings',
    icon: '⚙️',
    description: 'Platform configuration & templates',
    group: 'settings',
    end: true,
  },
  {
    to: '/admin/settings/email-templates',
    label: 'Email Templates',
    icon: '✉️',
    description: 'Transactional notification templates',
    group: 'settings',
    subItem: true,
  },
  {
    to: '/admin/settings/push-templates',
    label: 'Push Templates',
    icon: '📱',
    description: 'Mobile & web push notifications',
    group: 'settings',
    subItem: true,
  },
  { to: '/admin/refunds/dashboard', label: 'Refunds', icon: '💰', description: 'Platform-wide refund requests and status', group: 'management' },
];

const AdminLayout = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, sessionExpired, logout, refreshAuth } = useAuthContext();

  const isAdmin = isAdminUser(user);
  // Mobile (<md) admin nav is collapsed behind a menu toggle so page
  // content comes first instead of the full 16-item sidebar stacking
  // above it. Desktop keeps the always-visible sidebar (md:block).
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // Close on navigation (nav-link tap or any route change).
  useEffect(() => { setMobileNavOpen(false); }, [location.pathname]);
  // Close on Escape while open.
  useEffect(() => {
    if (!mobileNavOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);
  // PRD 258: flagged-transaction badge on Fraud Detection (pending +
  // escalated = awaiting an admin decision), refreshed every 30s and
  // immediately after a review elsewhere in the admin shell.
  const [fraudPendingCount, setFraudPendingCount] = useState(null);
  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const stats = await fraudApi.getStats();
        if (!cancelled) {
          setFraudPendingCount((stats?.pending ?? 0) + (stats?.escalated ?? 0));
        }
      } catch { /* keep last known count; badge is advisory */ }
    };
    void load();
    const timer = setInterval(load, 30000);
    window.addEventListener('eventiq:fraud-reviewed', load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('eventiq:fraud-reviewed', load);
    };
  }, [isAdmin, location.pathname]);

  // Hooks run unconditionally, before the non-admin early return below:
  // a mid-session role flip must not change the hook count.
  // ── Session-expiry guard ──
  // The axios interceptor dispatches 'session-expired' when a 401 survives the
  // CSRF refresh attempt. The AuthContext clears the local user, but the
  // ProtectedRoute only re-evaluates on navigation — so a data-fetching page
  // (like the email-template editor) can stay mounted on a dead session.
  // Listen here and bounce the admin back to login.
  useEffect(() => {
    const handleSessionExpired = () => {
      if (user) return; // already cleared by AuthContext
      navigate('/login', { replace: true, state: { from: location, message: 'Your session has expired. Please log in again.', messageType: 'warning' } });
    };
    window.addEventListener('session-expired', handleSessionExpired);
    return () => window.removeEventListener('session-expired', handleSessionExpired);
  }, [user, navigate, location]);

  // If the session just expired while we're mounted, redirect immediately.
  useEffect(() => {
    if (sessionExpired && user === null) {
      navigate('/login', { replace: true, state: { from: location, message: 'Your session has expired. Please log in again.', messageType: 'warning' } });
    }
  }, [sessionExpired, user, navigate, location]);

  // ── Role-change guard ──
  // If the admin is demoted mid-session (e.g. via another tab or admin action),
  // the AuthContext dispatches a 'role-change' event. Non-admins must be bounced
  // away from admin-only pages immediately — not just on next navigation.
  useEffect(() => {
    const handleRoleChange = () => {
      const isAdmin = isAdminUser(user);
      if (!isAdmin) {
        navigate('/access-denied', { replace: true, state: { deniedByRole: 'admin', attemptedPath: location.pathname, message: 'Your administrator access has been revoked.', messageType: 'warning' } });
      }
    };
    window.addEventListener('role-change', handleRoleChange);
    return () => window.removeEventListener('role-change', handleRoleChange);
  }, [user, navigate, location]);

  // PRD 267: re-check role immediately on an admin-endpoint 403, and
  // bounce to Not Authorized if this mount once had admin and lost it.
  const hadAdminRef = useRef(false);
  useEffect(() => { if (isAdmin) hadAdminRef.current = true; }, [isAdmin]);
  useEffect(() => {
    const onForbidden = () => { void refreshAuth?.(); };
    window.addEventListener('eventiq:forbidden', onForbidden);
    return () => window.removeEventListener('eventiq:forbidden', onForbidden);
  }, [refreshAuth]);
  useEffect(() => {
    if (user && !isAdmin && hadAdminRef.current) {
      navigate('/access-denied', { replace: true, state: { deniedByRole: 'admin', attemptedPath: location.pathname, message: 'Your administrator access has been revoked.', messageType: 'warning' } });
    }
  }, [user, isAdmin, navigate, location.pathname]);

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-8 shadow-sm text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 border border-amber-100 text-2xl">🔒</div>
          <h2 className="text-xl font-bold text-slate-900">Not Authorized</h2>
          <p className="mt-2 text-sm text-slate-500">You don't have permission to access the admin panel.</p>
          <div className="mt-6 flex justify-center gap-3">
            <a href="/" className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700">← Back to Home</a>
          </div>
        </div>
      </div>
    );
  }

  const activeItem = adminNavItems
    .filter((item) => item.to === location.pathname || location.pathname.startsWith(item.to + '/'))
    .sort((a, b) => b.to.length - a.to.length)[0];

  // ── Settings section: always rendered inside AdminLayout, which itself sits
  // behind <ProtectedRoute requiredRole="admin">. Every visitor here is an admin,
  // so the sub-items are always visible — there's no further role gate.
  const managementItems = adminNavItems.filter(item => item.group === 'management');
  const complianceItems = adminNavItems.filter(item => item.group === 'compliance');
  const settingsItems = adminNavItems.filter(item => item.group === 'settings');

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        {/* Breadcrumb */}
        <nav className="mb-4 flex flex-wrap items-center gap-2 text-sm" aria-label="Breadcrumb">
          <Link
            to="/admin"
            className="text-slate-500 hover:text-slate-700 font-medium"
          >
            Admin
          </Link>
          {activeItem && activeItem.to !== '/admin' && (
            activeItem.subItem ? (
              <>
                <span className="text-slate-400">/</span>
                <Link
                  to="/admin/settings"
                  className="text-slate-500 hover:text-slate-700 font-medium capitalize"
                >
                  {activeItem.group}
                </Link>
                <span className="text-slate-400">/</span>
                <span className="text-slate-700 font-medium">
                  {activeItem.label}
                </span>
              </>
            ) : (
              <>
                <span className="text-slate-400">/</span>
                <span className="text-slate-700 font-medium">
                  {activeItem.label}
                </span>
              </>
            )
          )}
        </nav>

        <div className="mb-4">
          <AdminHeader
            user={user}
            onLogout={logout ? async () => { await logout(); navigate('/login'); } : undefined}
            onSearch={(q) => { if (q) navigate(`/admin/users?search=${encodeURIComponent(q)}`); }}
            onDateRangeChange={(start, end) => {
              if (start && end && end >= start) navigate(`/admin?start=${start}&end=${end}`);
            }}
          />
        </div>
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
            Admin Panel
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            Manage platform settings, users, and security.
          </p>
          </div>
          <NotificationBell />
        </div>

        <div className="flex min-w-0 flex-col md:flex-row gap-4 md:gap-8">
          {/* Mobile nav toggle (hidden on desktop, where the sidebar
              is always visible). Shows the current section. */}
          <button
            type="button"
            aria-expanded={mobileNavOpen}
            aria-controls="admin-nav"
            aria-label={`Admin menu${activeItem ? `, current section ${activeItem.label}` : ''}`}
            onClick={() => setMobileNavOpen((open) => !open)}
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left shadow-sm md:hidden"
          >
            <span aria-hidden="true" className="text-lg leading-none">☰</span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500">Admin menu</span>
              <span className="block truncate text-sm font-semibold text-slate-900">
                {activeItem ? `${activeItem.icon} ${activeItem.label}` : 'Admin'}
              </span>
            </span>
            <span
              aria-hidden="true"
              className={`text-slate-400 transition-transform ${mobileNavOpen ? 'rotate-180' : ''}`}
            >
              ▾
            </span>
          </button>

          {/* Sidebar Navigation: collapsed on mobile until toggled,
              always visible on desktop. */}
          <nav
            id="admin-nav"
            aria-label="Admin"
            className={`${mobileNavOpen ? 'block' : 'hidden'} w-full flex-shrink-0 md:block md:w-64`}
          >
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              {/* Management Section */}
              <div>
                <div className="px-4 py-2 bg-slate-50 border-b border-slate-100">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Management
                  </span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {managementItems.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.to === '/admin'}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors ${
                            isActive
                              ? 'bg-indigo-50 text-indigo-700 border-l-4 border-indigo-600'
                              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-l-4 border-transparent'
                          }`
                        }
                      >
                        <span className="text-lg">{item.icon}</span>
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold">{item.label}</div>
                          <div className="text-xs text-slate-400 font-normal">{item.description}</div>
                        </div>
                        {item.to === '/admin/fraud/dashboard' && fraudPendingCount > 0 && (
                          <span
                            data-testid="fraud-pending-badge"
                            aria-label={`${fraudPendingCount} flagged transactions awaiting review`}
                            className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-bold text-white"
                          >
                            {fraudPendingCount}
                          </span>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Compliance Section */}
              <div>
                <div className="px-4 py-2 bg-slate-50 border-b border-slate-100">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Compliance
                  </span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {complianceItems.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors ${
                            isActive
                              ? 'bg-indigo-50 text-indigo-700 border-l-4 border-indigo-600'
                              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-l-4 border-transparent'
                          }`
                        }
                      >
                        <span className="text-lg">{item.icon}</span>
                        <div>
                          <div className="font-semibold">{item.label}</div>
                          <div className="text-xs text-slate-400 font-normal">{item.description}</div>
                        </div>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Settings Section */}
              <div>
                <div className="px-4 py-2 bg-slate-50 border-b border-slate-100">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Settings
                  </span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {settingsItems.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        className={({ isActive }) =>
                          item.subItem
                            ? `flex min-h-[44px] items-center gap-2 pl-10 pr-4 py-2.5 text-sm transition-colors border-l-4 md:min-h-0 ${
                                isActive
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-600'
                                  : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800 border-transparent'
                              }`
                            : `flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors border-l-4 ${
                                isActive
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-600'
                                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-transparent'
                              }`
                        }
                      >
                        {item.subItem ? (
                          <>
                            <span className="text-slate-300 select-none" aria-hidden="true">└</span>
                            <span className="text-base">{item.icon}</span>
                            <span>{item.label}</span>
                          </>
                        ) : (
                          <>
                            <span className="text-lg">{item.icon}</span>
                            <div>
                              <div className="font-semibold">{item.label}</div>
                              <div className="text-xs text-slate-400 font-normal">{item.description}</div>
                            </div>
                          </>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>

            </div>
          </nav>

          {/* Main Content */}
          <main className="flex-1 min-w-0">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
};

export default AdminLayout;
