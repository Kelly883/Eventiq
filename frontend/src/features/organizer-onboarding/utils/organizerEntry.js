import { getUserRoles } from '../../../lib/authRoles';

/**
 * Single rule for every "sell tickets" entry point (homepage header,
 * attendee top bar, account menu, attendee dashboard, footer/hero):
 *
 * - Organizers go straight to creating an event.
 * - Everyone else (signed-in attendee or guest) goes to the onboarding
 *   page. That route is ProtectedRoute-guarded, so a guest is sent to
 *   login with a return path back to onboarding, and a signed-in
 *   non-organizer sees the Tier 0 terms before confirming.
 *
 * The onboarding route deliberately lives under /dashboard/, not
 * /organizer/: safeRedirectPath() sends non-organizers away from
 * /organizer/* after login, which would strand the return trip.
 */
export const BECOME_ORGANIZER_PATH = '/dashboard/become-organizer';
export const CREATE_EVENT_PATH = '/organizer/events/create';
export const ORGANIZER_DASHBOARD_PATH = '/dashboard/organizer';
export const ORGANIZER_VERIFICATION_PATH = '/organizer/verification';

export function isOrganizerUser(user) {
  return getUserRoles(user).includes('organizer');
}

export function organizerEntry(user) {
  return isOrganizerUser(user)
    ? { to: CREATE_EVENT_PATH, label: 'Create event' }
    : { to: BECOME_ORGANIZER_PATH, label: 'Become an organizer' };
}
