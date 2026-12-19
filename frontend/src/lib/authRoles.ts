export function getUserRoles(user: any): string[] {
  if (!user) return [];
  const roles = new Set<string>();

  const addRole = (value: unknown) => {
    if (typeof value !== 'string') return;
    roles.add(value.toLowerCase());
  };
  if (user.role && typeof user.role === 'string') {
    addRole(user.role);
  }
  if (user.roleRelation?.name) {
    addRole(user.roleRelation.name);
  }
  (user.roles || []).forEach((r: any) => {
    // Roles arrive as objects ({name}) from /auth/me and as plain
    // strings from the /users/me/profile contract; accept both.
    if (typeof r === 'string') addRole(r);
    else if (r?.name) addRole(r.name);
  });

  return Array.from(roles);
}

/**
 * Single precedence for "which dashboard is this user's home":
 * admin -> organizer -> venue-only -> attendee. Multi-role users land on
 * the broadest dashboard they own (an organizer who also does venue
 * check-in still gets the organizer dashboard, with venue reachable from
 * its sidebar).
 */
export function getDashboardTarget(userOrRoles: any): string {
  const roles: string[] = Array.isArray(userOrRoles)
    ? userOrRoles.map((r) => String(r).toLowerCase())
    : getUserRoles(userOrRoles);
  if (roles.includes('admin')) return '/admin';
  if (roles.includes('organizer')) return '/dashboard/organizer';
  if (roles.includes('venue_staff')) return '/venue/dashboard';
  return '/dashboard';
}

export function getDashboardLabel(userOrRoles: any): string {
  switch (getDashboardTarget(userOrRoles)) {
    case '/admin':
      return 'Admin Dashboard';
    case '/dashboard/organizer':
      return 'Organizer Dashboard';
    case '/venue/dashboard':
      return 'Venue Dashboard';
    default:
      return 'Dashboard';
  }
}
