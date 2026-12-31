import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { isAdminUser } from '../../../lib/authRoles';
import NotificationBell from '../../notifications/components/NotificationBell';
import { AdminHeader } from './common/AdminHeader';
import { AdminIcon } from './common/AdminIcon';
import { fraudApi } from '../../fraud/services/fraudApi';

const adminNavItems = [
  { to: '/admin', label: 'Dashboard', icon: 'chart', description: 'Platform overview & delivery status', group: 'management' },
  { to: '/admin/users', label: 'Users', icon: 'users', description: 'Platform user management', group: 'management' },
  { to: '/admin/organizers', label: 'Organizers', icon: 'ticket', description: 'Organizer verification and fraud holds', group: 'management' },
  { to: '/admin/events', label: 'Events', icon: 'calendar', description: 'Platform event moderation and management', group: 'management' },
  { to: '/admin/payments', label: 'Payments', icon: 'card', description: 'Payment reconciliation', group: 'management' },
  { to: '/admin/roles', label: 'Roles', icon: 'shield', description: 'Manage admin roles and permissions', group: 'management' },
  { to: '/admin/approvals', label: 'Pending Approvals', icon: 'check', description: 'Second-admin approval for role and access requests', group: 'management' },
  { to: '/admin/fraud/dashboard', label: 'Fraud Detection', icon: 'search', description: 'Monitor flagged transactions', group: 'management' },
  { to: '/admin/delivery/dashboard', label: 'Delivery', icon: 'box', description: 'Ticket delivery management', group: 'management' },
  { to: '/admin/analytics', label: 'Analytics', icon: 'trend', description: 'Platform-wide analytics', group: 'management' },
  { to: '/admin/compliance/audit-logs', label: 'Audit Logs', icon: 'clipboard', description: 'Platform audit trail and activity logs', group: 'compliance' },
  { to: '/admin/compliance/reports', label: 'Compliance Reports', icon: 'file', description: 'Generated compliance reports and exports', group: 'compliance' },
  { to: '/admin/settlements/dashboard', label: 'Settlements', icon: 'chart', description: 'Platform-wide financial overview across all events and organizers.', group: 'management' },
  {
    to: '/admin/settings',
    label: 'Settings',
    icon: 'gear',
    description: 'Platform configuration & templates',
    group: 'settings',
    end: true,
  },
  {
    to: '/admin/settings/email-templates',
    label: 'Email Templates',
    icon: 'mail',
    description: 'Transactional notification templates',
    group: 'settings',
    subItem: true,
  },
  {
    to: '/admin/settings/push-templates',
    label: 'Push Templates',
    icon: 'phone',
    description: 'Mobile & web push notifications',
    group: 'settings',
    subItem: true,
  },
  { to: '/admin/refunds/dashboard', label: 'Refunds', icon: 'money', description: 'Platform-wide refund requests and status', group: 'management' },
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
  // Navigation feedback: clicking a nav item shows a loading bar +
  // live region until the route actually changes, so a slow lazy
  // chunk / data load never looks like a dead click on stale content.
  const [pendingNav, setPendingNav] = useState(null);
  useEffect(() => { setPendingNav(null); }, [location.pathname]);
  useEffect(() => {
    if (!pendingNav) return undefined;
    const t = setTimeout(() => setPendingNav(null), 15000);
    return () => clearTimeout(t);
  }, [pendingNav]);
  // New admin section starts at the top, not at the previous
  // section's scroll position.
  const firstPathRef = useRef(true);
  useEffect(() => {
    if (firstPathRef.current) { firstPathRef.current = false; return; }
    window.scrollTo({ top: 0 });
  }, [location.pathname]);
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
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 border border-amber-100 text-2xl"><AdminIcon name="lock" size={26} className="text-amber-600" /></div>
          <h2 className="text-xl font-bold text-slate-900">Not Authorized</h2>
          <p className="mt-2 text-sm text-slate-500">You don't have permission to access the admin panel.</p>
          <div className="mt-6 flex justify-center gap-3">
            <a href="/" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700">← Back to Home</a>
          </div>
        </div>
      </div>
    );
  }

  // Dashboard (/admin) matches exactly only — prefix-matching it would
  // label every admin sub-route (e.g. /admin/notifications) Dashboard.
  const activeItem = adminNavItems
    .filter((item) => item.to === location.pathname
      || (item.to !== '/admin' && location.pathname.startsWith(item.to + '/')))
    .sort((a, b) => b.to.length - a.to.length)[0];
  const sectionLabel = activeItem ? activeItem.label
    : location.pathname === '/admin/notifications' ? 'Notifications' : 'Admin';

  // ── Settings section: always rendered inside AdminLayout, which itself sits
  // behind <ProtectedRoute requiredRole="admin">. Every visitor here is an admin,
  // so the sub-items are always visible — there's no further role gate.
  const managementItems = adminNavItems.filter(item => item.group === 'management');
  const complianceItems = adminNavItems.filter(item => item.group === 'compliance');
  const settingsItems = adminNavItems.filter(item => item.group === 'settings');

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Attendee-style white header bar (logo left, menu/bell/account
          right) + search/date toolbar below it, full width like
          AttendeeLayout; page content keeps the padded container. */}
      <AdminHeader
        user={user}
        sectionLabel={sectionLabel}
        mobileMenu={(
          <button
            type="button"
            aria-expanded={mobileNavOpen}
            aria-controls="admin-nav"
            aria-label={`Admin menu, current section ${sectionLabel}`}
            onClick={() => setMobileNavOpen((open) => !open)}
            className="flex min-h-[44px] min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-2 text-left text-slate-700 hover:bg-slate-50 min-[480px]:px-2.5 md:hidden"
          >
            <span aria-hidden="true" className="flex flex-shrink-0 items-center justify-center text-slate-700">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
            </span>
            <span className="min-w-0 flex-1 overflow-hidden">
              <span className="sr-only">Admin menu</span>
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-slate-700 min-[480px]:text-sm">
                <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="hidden flex-shrink-0 min-[480px]:block"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
                {/* Long labels (Compliance Reports) ellipsize inside the
                    toggle instead of overflowing under the bell. */}
                <span className="min-w-0 truncate">{sectionLabel}</span>
              </span>
            </span>
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`flex-shrink-0 text-slate-400 transition-transform ${mobileNavOpen ? 'rotate-180' : ''}`}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        )}
        onLogout={logout ? async () => { await logout(); navigate('/login'); } : undefined}
        onSearch={(q) => { if (q) navigate(`/admin/users?search=${encodeURIComponent(q)}`); }}
        showDateRange={!location.pathname.startsWith('/admin/compliance/audit-logs')
          && !location.pathname.startsWith('/admin/payments')}
        onDateRangeChange={(start, end) => {
          if (start && end && end >= start) navigate(`/admin?start=${start}&end=${end}`);
        }}
      >
        <NotificationBell to="/admin/notifications" className="min-h-[44px] min-w-[44px] shrink-0" />
      </AdminHeader>

      <div className="mx-auto max-w-7xl px-3 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-6 lg:px-8">
        <div className="flex min-w-0 flex-col md:flex-row gap-4 md:gap-8">
          {/* Sidebar Navigation: collapsed on mobile until the header toggle opens it,
              always visible on desktop. */}
          <nav
            id="admin-nav"
            aria-label="Admin"
            className={`${mobileNavOpen ? 'block' : 'hidden'} w-full flex-shrink-0 md:block md:w-64`}
          >
            <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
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
                        onClick={() => { if (item.to !== location.pathname) setPendingNav(item.label); }}
                        end={item.to === '/admin'}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors ${
                            isActive
                              ? 'bg-indigo-50 text-indigo-700 border-l-4 border-indigo-600'
                              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-l-4 border-transparent'
                          }`
                        }
                      >
                        <span aria-hidden="true" className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700"><AdminIcon name={item.icon} size={18} /></span>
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
                        onClick={() => { if (item.to !== location.pathname) setPendingNav(item.label); }}
                        className={({ isActive }) =>
                          `flex items-center gap-3 px-4 py-3 text-sm font-medium transition-colors ${
                            isActive
                              ? 'bg-indigo-50 text-indigo-700 border-l-4 border-indigo-600'
                              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-l-4 border-transparent'
                          }`
                        }
                      >
                        <span aria-hidden="true" className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700"><AdminIcon name={item.icon} size={18} /></span>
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
                        onClick={() => { if (item.to !== location.pathname) setPendingNav(item.label); }}
                        end={item.end}
                        className={({ isActive }) =>
                          item.subItem
                            ? `flex min-h-[44px] items-center gap-2 pl-10 pr-4 py-2.5 text-sm transition-colors border-l-4 ${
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
                            <AdminIcon name={item.icon} size={16} className="flex-shrink-0" />
                            <span>{item.label}</span>
                          </>
                        ) : (
                          <>
                            <span aria-hidden="true" className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700"><AdminIcon name={item.icon} size={18} /></span>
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
          <main className="flex-1 min-w-0" aria-busy={Boolean(pendingNav)}>
            {pendingNav && (
              <div role="status" aria-live="polite" className="mb-3">
                <div className="h-1 overflow-hidden rounded bg-indigo-100">
                  <div className="h-full w-1/3 animate-pulse bg-indigo-600" />
                </div>
                <span className="mt-1 block text-xs font-medium text-indigo-700">Loading {pendingNav}…</span>
              </div>
            )}
            <Outlet key={location.pathname} />
          </main>
        </div>
      </div>
    </div>
  );
};

export default AdminLayout;
