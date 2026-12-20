import { describe, it, expect } from 'vitest';
import { safeRedirectPath } from '../redirect.js';

const organizer = { roles: [{ name: 'organizer' }] };
const attendee = { roles: [{ name: 'attendee' }] };

describe('safeRedirectPath', () => {
  it('sends non-organizers away from /developer instead of an extra hop', () => {
    expect(safeRedirectPath('/developer', attendee)).toBe('/access-denied');
    expect(safeRedirectPath('/developer/keys', attendee)).toBe('/access-denied');
  });

  it('lets organizers return to /developer after login', () => {
    expect(safeRedirectPath('/developer', organizer)).toBe('/developer');
  });

  it('keeps existing organizer/admin guards', () => {
    expect(safeRedirectPath('/organizer/settings', attendee)).toBe('/access-denied');
    expect(safeRedirectPath('/organizer/settings', organizer)).toBe('/organizer/settings');
    expect(safeRedirectPath('/admin', organizer)).toBe('/access-denied');
    expect(safeRedirectPath('/dashboard', attendee)).toBe('/dashboard');
    // PRD 259/260: ticket deep links survive the login round-trip.
    expect(safeRedirectPath('/my-tickets/42/status', attendee)).toBe('/my-tickets/42/status');
    expect(safeRedirectPath('/my-tickets/42', attendee)).toBe('/my-tickets/42');
    expect(safeRedirectPath('/my-tickets', attendee)).toBe('/my-tickets');
  });
});
