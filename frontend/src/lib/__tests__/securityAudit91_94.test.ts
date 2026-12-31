import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { templatedPath } from '../analytics';
import { scrubMonitoringString, scrubMonitoringValue } from '../monitoring';
import {
  saveTicketingDraft, consumeTicketingDraft, ticketingDraftKey,
} from '../../features/ticketing/utils/ticketingDraft';

describe('audit #91 bearer ticket code not logged', () => {
  it('offline sync failure log carries scan id/status, never ticketCode or raw error', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/features/offline/services/offlineSyncStore.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/console\.(error|warn|log)\([^)]*ticketCode/);
    expect(source).toContain("console.error('Failed to sync check-in'");
    expect(source).toContain('scanId: item.id');
  });
});

describe('audit #92 ticketing draft bound to account', () => {
  beforeEach(() => sessionStorage.clear());

  it('same account restores, different account gets nothing and draft is discarded', () => {
    const tiers = [{ name: 'Secret VIP', price: '9999' }];
    expect(saveTicketingDraft(sessionStorage, 5, 'user-a', tiers)).toBe(true);

    expect(consumeTicketingDraft(sessionStorage, 5, 'user-b')).toBeNull();
    // Foreign draft was removed, so even the owner cannot resurrect it.
    expect(sessionStorage.getItem(ticketingDraftKey(5))).toBeNull();
    expect(consumeTicketingDraft(sessionStorage, 5, 'user-a')).toBeNull();
  });

  it('owner restores own draft exactly once', () => {
    const tiers = [{ name: 'GA', price: '1000' }];
    saveTicketingDraft(sessionStorage, 5, 42, tiers);
    expect(consumeTicketingDraft(sessionStorage, 5, '42')).toEqual(tiers);
    expect(consumeTicketingDraft(sessionStorage, 5, 42)).toBeNull();
  });

  it('legacy unbound draft is discarded, unknown account leaves record in place', () => {
    sessionStorage.setItem(ticketingDraftKey(5), JSON.stringify([{ name: 'Legacy' }]));
    expect(consumeTicketingDraft(sessionStorage, 5, null)).toBeNull();
    expect(sessionStorage.getItem(ticketingDraftKey(5))).not.toBeNull();
    expect(consumeTicketingDraft(sessionStorage, 5, 'user-a')).toBeNull();
    expect(sessionStorage.getItem(ticketingDraftKey(5))).toBeNull();
  });

  it('no account id means no draft is written', () => {
    expect(saveTicketingDraft(sessionStorage, 5, null, [{ name: 'GA' }])).toBe(false);
    expect(sessionStorage.getItem(ticketingDraftKey(5))).toBeNull();
  });
});

describe('audit #93 analytics pathname templating', () => {
  it('replaces ticket/event/order ids and slugs with :id', () => {
    expect(templatedPath('/my-tickets/12345')).toBe('/my-tickets/:id');
    expect(templatedPath('/my-tickets/9f2c1ab4-1234-4abc-9def-0123456789ab/delivery'))
      .toBe('/my-tickets/:id/delivery');
    expect(templatedPath('/organizer/events/77/analytics')).toBe('/organizer/events/:id/analytics');
    expect(templatedPath('/organizer/events/77/ticketing/tier/3/edit'))
      .toBe('/organizer/events/:id/ticketing/tier/:id/edit');
    expect(templatedPath('/events/lagos-sunset-live')).toBe('/events/:id');
    expect(templatedPath('/analytics/77')).toBe('/analytics/:id');
    expect(templatedPath('/order/555/confirmation')).toBe('/order/:id/confirmation');
    expect(templatedPath('/o/12')).toBe('/o/:id');
  });

  it('keeps static routes distinguishable', () => {
    expect(templatedPath('/events')).toBe('/events');
    expect(templatedPath('/organizer/events')).toBe('/organizer/events');
    expect(templatedPath('/events/calendar/day/2027-01-16')).toBe('/events/calendar/day/:id');
    expect(templatedPath('/login')).toBe('/login');
  });
});

describe('audit #94 monitoring scrubbing', () => {
  it('strips URL query/fragment, bearer tokens, JWTs and emails from strings', () => {
    const dirty = 'GET https://app.example/reset-password?token=abc123&email=a@b.com failed '
      + 'Authorization: Bearer <redacted> for user@example.com '
      + 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart';
    const clean = scrubMonitoringString(dirty);
    expect(clean).not.toContain('abc123');
    expect(clean).not.toContain('sekret-token-value');
    expect(clean).not.toContain('user@example.com');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).toContain('https://app.example/reset-password');
  });

  it('redacts sensitive keys recursively in context/event payloads', () => {
    const clean = scrubMonitoringValue({
      area: 'fraud',
      authorization: 'Bearer <redacted>',
      nested: { email: 'a@b.com', status: 500, url: 'https://x.test/verify?token=t1' },
      headers: { Cookie: 'session=abc', 'X-Request-Id': 'r1' },
    }) as Record<string, any>;
    expect(clean.authorization).toBe('[redacted]');
    expect(clean.nested.email).toBe('[redacted]');
    expect(clean.nested.status).toBe(500);
    expect(clean.nested.url).toBe('https://x.test/verify');
    expect(clean.headers.Cookie).toBe('[redacted]');
    expect(clean.headers['X-Request-Id']).toBe('r1');
  });

  it('truncates beyond depth cap instead of returning raw nested secrets', () => {
    let deep: Record<string, unknown> = { token: 'deep-secret', note: 'x' };
    for (let i = 0; i < 10; i += 1) deep = { nested: deep };
    const clean = JSON.stringify(scrubMonitoringValue(deep));
    expect(clean).not.toContain('deep-secret');
    expect(clean).toContain('[redacted-depth]');
    // Circular structures terminate and never pass through raw.
    const circular: Record<string, unknown> = { password: 'pw-secret' };
    circular.self = circular;
    const cleanCircular = JSON.stringify(scrubMonitoringValue(circular));
    expect(cleanCircular).not.toContain('pw-secret');
  });

  it('redacts otp/pin/account/bvn/dob/address keys, keeps diagnostics', () => {
    const clean = scrubMonitoringValue({
      otp: '123456', pin: '9876', account_number: '0123456789',
      bvn: '12345678901', dateOfBirth: '1990-05-01',
      home_address: '1 Secret Street', verification_code: 'abc',
      status_code: 500, author: 'ops', area: 'checkout',
    }) as Record<string, any>;
    expect(clean.otp).toBe('[redacted]');
    expect(clean.pin).toBe('[redacted]');
    expect(clean.account_number).toBe('[redacted]');
    expect(clean.bvn).toBe('[redacted]');
    expect(clean.dateOfBirth).toBe('[redacted]');
    expect(clean.home_address).toBe('[redacted]');
    expect(clean.verification_code).toBe('[redacted]');
    expect(clean.status_code).toBe(500);
    expect(clean.author).toBe('ops');
    expect(clean.area).toBe('checkout');
  });

  it('scrubs Basic auth and quoted sensitive assignments in strings', () => {
    const clean = scrubMonitoringString(
      'Authorization: Basic dXNlcjpwYXNz {"token": "abc123", "otp": "456789"} pin=1111',
    );
    expect(clean).not.toContain('dXNlcjpwYXNz');
    expect(clean).not.toContain('abc123');
    expect(clean).not.toContain('456789');
    expect(clean).not.toContain('1111');
  });

  it('init wires beforeSend/beforeBreadcrumb and disables default PII', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/monitoring.ts'), 'utf8');
    expect(source).toContain('beforeSend:');
    expect(source).toContain('beforeBreadcrumb:');
    expect(source).toContain('sendDefaultPii: false');
    expect(source).not.toContain('sentry.captureException(error,');
  });
});
