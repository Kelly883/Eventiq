// Central, single source of truth for post-login redirects.
//
// Used by:
//  - LoginPage  (after successful login)
//  - App.jsx    (deep-link recovery effect)
//
// The `from` value may be a plain path string OR the `location` object that
// ProtectedRoute stores in `state.from` — normalize both here so the two
// consumers can never drift apart.

export function normalizeFromPath(from) {
  if (!from) return null;
  if (typeof from === 'string') return from;
  if (from.pathname) return `${from.pathname}${from.search || ''}${from.hash || ''}`;
  return null;
}

import { getUserRoles, getDashboardTarget } from '../../../lib/authRoles';
import { safeInternalPath } from '../../../lib/safeInternalPath';

// Given the requested path and the current user's roles, return the safest
// landing path (user can never be tracked into a route they lack permission for).
export function safeRedirectPath(from, user, fallback = '/dashboard') {
  // Same-origin absolute paths only: an external/protocol-relative/
  // script `from` (open redirect after login) falls back safely.
  const target = safeInternalPath(normalizeFromPath(from))
    ?? safeInternalPath(fallback)
    ?? '/dashboard';
  const pathname = target.split(/[?#]/)[0];
  const roles = getUserRoles(user);

  if (pathname === '/dashboard/organizer' && !roles.includes('organizer')) {
    return '/dashboard';
  }
  if ((pathname === '/admin' || pathname.startsWith('/admin/')) && !roles.includes('admin')) {
    return '/access-denied';
  }
  if (
    (pathname === '/developer' || pathname.startsWith('/developer/')) &&
    !roles.includes('organizer')
  ) {
    return '/access-denied';
  }
  if (pathname.startsWith('/organizer/') && !roles.includes('organizer')) {
    return '/access-denied';
  }
  if (
    (pathname.startsWith('/venue/') || pathname.startsWith('/check-in')) &&
    !roles.includes('venue_staff') &&
    !roles.includes('organizer') &&
    !roles.includes('admin')
  ) {
    return '/dashboard';
  }
  return target;
}

// Role-aware default landing page (used when there's no saved `from`).
export function defaultRedirect(user) {
  return getDashboardTarget(user);
}
