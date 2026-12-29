import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../api', () => ({ api: { post: vi.fn(), defaults: {} } }));

import { buildTicketIcs } from '../../features/checkout/services/ticketDeliveryService';
import {
  OrganizerUpdateSchema,
  SocialLinksSchema,
} from '../../features/organizer-profile/validation/organizer';

describe('ICS CR escape (both twins)', () => {
  it('escapes bare CR, CRLF and LF so no ICS line can be injected', () => {
    const ics = buildTicketIcs({
      ticket: { id: '1\rBEGIN:VEVENT', eventTitle: 'Show\rBEGIN:VEVENT\r\nX-Evil:1\nEND:VEVENT', eventVenue: 'Hall\rATTENDEE:evil@example.com' },
      event: null,
    });
    const lines = ics.split('\r\n');
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.some((l) => l.startsWith('X-Evil'))).toBe(false);
    expect(lines.some((l) => l.startsWith('ATTENDEE'))).toBe(false);
    expect(ics).toContain('SUMMARY:Show\\nBEGIN:VEVENT\\nX-Evil:1\\nEND:VEVENT');
    // No bare CR survives outside the CRLF line separators.
    expect(ics.replace(/\r\n/g, '')).not.toContain('\r');
  });

  it('the .js twin carries the same CR escape', () => {
    const js = readFileSync(
      resolve(process.cwd(), 'src/features/checkout/services/ticketDeliveryService.js'),
      'utf8',
    );
    expect(js).toContain(String.raw`.replace(/\r\n|\r|\n/g, '\\n')`);
  });
});

describe('profile URL validation', () => {
  const base = { displayName: 'Ada Events' };
  it('requires https website/social links', () => {
    expect(OrganizerUpdateSchema.safeParse({ ...base, website: 'https://example.com' }).success).toBe(true);
    expect(OrganizerUpdateSchema.safeParse({ ...base, website: 'http://example.com' }).success).toBe(false);
    expect(SocialLinksSchema.safeParse({ twitter: 'http://twitter.com/x' }).success).toBe(false);
    expect(SocialLinksSchema.safeParse({ twitter: 'https://twitter.com/x' }).success).toBe(true);
    expect(SocialLinksSchema.safeParse({ twitter: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('avatarUrl must be an own-storage avatar object', () => {
    expect(OrganizerUpdateSchema.safeParse({ ...base, avatarUrl: '/storage/avatars/42/a.png' }).success).toBe(true);
    expect(OrganizerUpdateSchema.safeParse({ ...base, avatarUrl: 'avatars/42/a.webp' }).success).toBe(true);
    expect(OrganizerUpdateSchema.safeParse({ ...base, avatarUrl: 'https://tracker.example/a.png' }).success).toBe(false);
    expect(OrganizerUpdateSchema.safeParse({ ...base, avatarUrl: 'http://example.com/avatars/42/a.png' }).success).toBe(false);
  });
});

describe('echo websocket transport', () => {
  it('offers wss only, never plaintext ws', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/features/qr-code-ticketing/services/echoService.js'),
      'utf8',
    );
    expect(src).toContain("enabledTransports: ['wss']");
    expect(src).not.toContain("'ws'");
    expect(src).not.toMatch(/\bwsPort:/);
  });
});
