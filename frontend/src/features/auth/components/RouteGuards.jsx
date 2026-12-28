import React, { useEffect, useRef } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import { showToast } from '../../../lib/api';
import { LoadingSpinner } from '../../common';
import { normalizeFromPath, safeRedirectPath } from '../utils';
import { getUserRoles, getDashboardTarget } from '../../../lib/authRoles';

const getUserRole = (user) => {
  const roles = getUserRoles(user);
  if (roles.includes('admin')) return 'admin';
  if (roles.includes('organizer')) return 'organizer';
  return null;
};

/**
 * Redirects while firing a toast once, from an effect — never during render
 * (keeps the guard pure under StrictMode double-rendering).
 */
const ToastRedirect = ({ to, state = undefined, title, description, type }) => {
  useEffect(() => {
    showToast(title, description, type, 5000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <Navigate to={to} replace state={state} />;
};

export const ProtectedRoute = ({ children, requiredRole = null, requiredRoles = null, unauthenticatedToast = true, deniedPage = null }) => {
  const { user, loading, checkAdminAccess } = useAuthContext();
  const location = useLocation();
  // PRD 245: demoted-while-viewing. Remember that this mount once had
  // admin access so losing it mid-view (role poll / role-change event)
  // reads as a revocation, not a first-time access denial.
  const hadAdminRef = useRef(false);
  const isAdminNow = Boolean(user) && checkAdminAccess();
  useEffect(() => {
    if (isAdminNow) hadAdminRef.current = true;
  }, [isAdminNow]);

  if (loading) {
    return <LoadingSpinner message="Checking authentication..." />;
  }

  if (!user) {
    // Toast copy matches the destination: door staff heading to the
    // check-in desk are not told to sign in "to view your tickets".
    const path = location.pathname;
    const destinationTitle = path.startsWith('/check-in') || path.startsWith('/venue')
      ? 'Sign in to access the check-in desk'
      : path.startsWith('/my-tickets')
        ? 'Sign in to view your tickets'
        : path.startsWith('/admin')
          ? 'Sign in to access admin'
          : path.startsWith('/settings')
            ? 'Sign in to customize your preferences'
            : 'Sign in to continue';
    const toastTitle = unauthenticatedToast ? destinationTitle : 'Session Expired';
    const toastDescription = unauthenticatedToast ? '' : 'Your session has expired. Please log in again.';
    return (
      <ToastRedirect
        to="/login"
        state={{ from: location }}
        title={toastTitle}
        description={toastDescription}
        type="warning"
      />
    );
  }

  // Check multiple roles (OR logic - any one role grants access)
  if (requiredRoles && requiredRoles.length > 0) {
    const userRoles = getUserRoles(user);
    const hasRequiredRole = requiredRoles.some((role) => userRoles.includes(role));
    if (!hasRequiredRole) {
      if (deniedPage) return deniedPage;
      const isCheckInRoute = location.pathname.startsWith('/check-in') || location.pathname.startsWith('/venue');
      if (isCheckInRoute) {
        return (
          <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
            <section aria-labelledby="check-in-denied-heading" className="max-w-md w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 sm:p-8 shadow-sm text-center">
              <div aria-hidden="true" className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-indigo-50 border border-indigo-100 text-indigo-700">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              </div>
              <h1 id="check-in-denied-heading" className="text-xl font-bold text-slate-900">Not Authorized</h1>
              <p className="mt-2 text-sm text-slate-600">You don&apos;t have permission to access check-in. A venue staff or organizer role is required.</p>
              <div className="mt-6 flex flex-wrap justify-center gap-3">
                <Link to="/" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2">Back to Home</Link>
                <Link to="/dashboard" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2">Go to Dashboard</Link>
              </div>
            </section>
          </div>
        );
      }
      return (
        <ToastRedirect
          to="/dashboard"
          state={{
            deniedByRole: requiredRoles.join('|'),
            attemptedPath: location.pathname,
            message: `Access denied. Required roles: ${requiredRoles.join(' or ')}.`,
            messageType: 'warning',
          }}
          title="Access Denied"
          description={`You need one of these roles: ${requiredRoles.join(', ')}`}
          type="warning"
        />
      );
    }
  }

  if (requiredRole === 'admin' && !checkAdminAccess()) {
    if (deniedPage) return deniedPage;
    // PRD 265: an organizer reaching for admin settlements lands on
    // their own payouts page with an Access Denied toast, not a dead end.
    if (location.pathname.startsWith('/admin/settlements')
      && getUserRoles(user).includes('organizer')) {
      return (
        <ToastRedirect
          to="/organizer/payouts"
          state={{ deniedByRole: 'admin', attemptedPath: location.pathname }}
          title="Access Denied"
          description="Settlements are admin-only — here are your payouts."
          type="warning"
        />
      );
    }
    // PRD step 111: non-admins heading for role management land on their
    // own permissions page (where they can request elevation), not a
    // dead-end denied page.
    if (location.pathname === '/admin/roles') {
      const revoked = hadAdminRef.current;
      return (
        <ToastRedirect
          to="/settings/permissions"
          state={{
            deniedByRole: 'admin',
            attemptedPath: location.pathname,
            message: revoked
              ? 'Your admin access has been revoked'
              : 'Access Denied — only admins can manage roles',
            messageType: 'warning',
          }}
          title={revoked ? 'Admin access revoked' : 'Access Denied'}
          description={revoked ? 'Your admin access has been revoked.' : 'Only admins can manage roles.'}
          type="warning"
        />
      );
    }
    return (
      <ToastRedirect
        to="/access-denied"
        state={{
          deniedByRole: 'admin',
          attemptedPath: location.pathname,
          message: 'That page is for administrators only.',
          messageType: 'warning',
        }}
        title="Access Denied"
        description="Administrators only."
        type="warning"
      />
    );
  }

  if (requiredRole === 'organizer' && !getUserRoles(user).includes('organizer')) {
    if (deniedPage) return deniedPage;
    // PRD 265: an admin (without organizer role) reaching for organizer
    // payouts lands on the admin settlements dashboard.
    if (location.pathname.startsWith('/organizer/payouts') && checkAdminAccess()) {
      return (
        <ToastRedirect
          to="/admin/settlements/dashboard"
          state={{ deniedByRole: 'organizer', attemptedPath: location.pathname }}
          title="Access Denied"
          description="Organizer payouts are organizer-only — here are platform settlements."
          type="warning"
        />
      );
    }
    return (
      <ToastRedirect
        to="/dashboard"
        state={{
          deniedByRole: 'organizer',
          attemptedPath: location.pathname,
          message: 'That page is for organizers only. You need organizer privileges to manage events.',
          messageType: 'warning',
        }}
        title="Access Denied"
        description="Organizers only — 403"
        type="warning"
      />
    );
  }

  return children;
};

// PRD 249: forgot/reset-password are token-gated, not auth-gated — an
// authenticated user following a reset link must reach the page, not be
// bounced to the dashboard (which would strand the reset flow).
const AUTH_PAGES_OPEN_TO_AUTHENTICATED = ['/forgot-password', '/reset-password'];

export const PublicRoute = ({ children }) => {
  const { user, loading } = useAuthContext();
  const location = useLocation();

  if (AUTH_PAGES_OPEN_TO_AUTHENTICATED.includes(location.pathname)) {
    return children;
  }

  // Don't block public routes (login/register) on initial auth check.
  // Show the page immediately and only redirect after we know the user is logged in.
  // This prevents "Checking authentication..." flash when an unauthenticated user
  // clicks "Create account" from the homepage.
  if (loading) {
    return children;
  }

  if (user) {
    const returnPath = normalizeFromPath(location.state?.from);
    if (returnPath) {
      return <Navigate to={safeRedirectPath(returnPath, user)} replace />;
    }

    // Same precedence as the header/default redirect:
    // admin -> organizer -> venue-only -> attendee.
    return <Navigate to={getDashboardTarget(user)} replace />;
  }

  return children;
};
