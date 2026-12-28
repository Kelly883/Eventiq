import { describe, it, expect } from 'vitest';
import appSource from '../App.jsx?raw';
import attendeeLayoutSource from '../features/dashboard/components/AttendeeLayout.jsx?raw';
import browseSource from '../features/events/pages/EventBrowsePage.jsx?raw';

describe('user dashboard page fixes', () => {
  it('browse filters never disappear when empty', () => {
    expect(browseSource).not.toContain('zeroInventory');
    expect(browseSource).toContain('id="event-search"');
    expect(browseSource).toContain('<FilterSidebar');
  });

  it('attendee nav is trimmed and cart is labelled', () => {
    for (const label of ['Notifications', 'Settings', 'My Events', 'Create event', 'Check-In', 'Become an organizer']) {
      expect(attendeeLayoutSource).not.toContain(`label: '${label}'`);
    }
    expect(attendeeLayoutSource).toContain('showLabel');
    expect(attendeeLayoutSource).toContain('max-w-[1600px]');
    expect(attendeeLayoutSource).not.toContain('overflow-x-auto');
  });

  it('home and help share the app header; duplicate settings routes redirect', () => {
    expect(appSource).not.toContain('!isHomepage');
    expect(appSource).toContain('path="delivery-preferences" element={<Navigate to="/settings/delivery-settings" replace />}');
    expect(appSource).toContain('path="device-localization" element={<Navigate to="/settings/offline-sync" replace />}');
  });

  it('attendee shell is not lazy and nav prefetches route chunks', () => {
    expect(appSource).toContain("import AttendeeLayout from './features/dashboard/components/AttendeeLayout';");
    expect(attendeeLayoutSource).toContain('prefetchRoute(link.to)');
  });
});
