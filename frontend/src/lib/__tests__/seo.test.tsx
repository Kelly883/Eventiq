import { describe, it, expect, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRIVATE_PREFIXES, resolveRouteSeo, useSeo, type SeoMeta } from '../seo';

// __dirname = frontend/src/lib/__tests__
const frontendRoot = resolve(__dirname, '../../..');

const PUBLIC_PATHS = [
  '/',
  '/events',
  '/events/calendar',
  '/about',
  '/contact',
  '/help',
  '/trust',
  '/terms',
  '/refund-policy',
];

describe('resolveRouteSeo — public routes', () => {
  it('gives every public route a unique title, description and canonical, indexable', () => {
    const metas = PUBLIC_PATHS.map((p) => resolveRouteSeo(p));
    expect(new Set(metas.map((m) => m.title)).size).toBe(PUBLIC_PATHS.length);
    expect(new Set(metas.map((m) => m.description)).size).toBe(PUBLIC_PATHS.length);
    expect(new Set(metas.map((m) => m.canonicalPath)).size).toBe(PUBLIC_PATHS.length);
    metas.forEach((m, i) => {
      expect(m.canonicalPath).toBe(PUBLIC_PATHS[i]);
      expect(m.robots).toBe('index, follow');
      expect(m.title).toMatch(/EventIQ/);
      expect(m.description.length).toBeGreaterThan(40);
    });
  });

  it('handles dynamic public routes and consolidates legacy/filtered variants', () => {
    expect(resolveRouteSeo('/events/13')).toMatchObject({
      canonicalPath: '/events/13',
      robots: 'index, follow',
    });
    expect(resolveRouteSeo('/o/7')).toMatchObject({
      canonicalPath: '/o/7',
      robots: 'index, follow',
    });
    // Legacy category + calendar-day URLs redirect; canonical points at target.
    expect(resolveRouteSeo('/events/category/music').canonicalPath).toBe('/events');
    expect(resolveRouteSeo('/events/calendar/day/2027-01-16').canonicalPath).toBe(
      '/events/calendar',
    );
    // Trailing slash / query never leak into the canonical.
    expect(resolveRouteSeo('/events/').canonicalPath).toBe('/events');
    expect(resolveRouteSeo('/events?category=music').canonicalPath).toBe('/events');
  });
});

describe('resolveRouteSeo — auth + private routes', () => {
  it('login/register are noindex, follow with unique titles', () => {
    const login = resolveRouteSeo('/login');
    const register = resolveRouteSeo('/register');
    expect(login.robots).toBe('noindex, follow');
    expect(register.robots).toBe('noindex, follow');
    expect(login.title).not.toBe(register.title);
  });

  it.each([
    '/dashboard',
    '/dashboard/become-organizer',
    '/dashboard/organizer',
    '/my-tickets',
    '/my-tickets/42',
    '/settings/account',
    '/checkout',
    '/checkout/callback',
    '/cart',
    '/admin',
    '/admin/users',
    '/organizer/events',
    '/organizer/events/9/edit',
    '/organizer/payouts',
    '/venue/dashboard',
    '/venue/check-in/9',
    '/check-in',
    '/check-in/stats',
    '/developer',
    '/notifications',
    '/favorites',
    '/offline-tickets',
    '/offline-sync-settings',
    '/verify-email',
    '/reset-password',
    '/forgot-password',
    '/admin-register',
    '/order/5/confirmation',
    '/analytics/9',
    '/my/profile',
  ])('%s is noindex, nofollow', (path) => {
    expect(resolveRouteSeo(path).robots).toBe('noindex, nofollow');
  });

  it('does not swallow public lookalikes', () => {
    // /organizer/<id> is the legacy public-profile redirect, but it lives
    // under the private /organizer prefix; the canonical public home is
    // /o/<id>, which must stay indexable.
    expect(resolveRouteSeo('/o/7').robots).toBe('index, follow');
    expect(resolveRouteSeo('/events').robots).toBe('index, follow');
  });

  it('unknown paths (SPA 404) are noindex, follow', () => {
    expect(resolveRouteSeo('/no-such-page')).toMatchObject({
      robots: 'noindex, follow',
      title: expect.stringMatching(/Not Found/),
    });
  });
});

function Probe({ meta, priority }: { meta: SeoMeta | null; priority?: number }) {
  useSeo(meta, priority);
  return null;
}

describe('useSeo hook', () => {
  beforeEach(() => {
    document.head.innerHTML = '<title>EventIQ</title>';
    document.title = 'EventIQ';
  });

  it('sets title/description/robots/canonical/OG/Twitter and restores on unmount', () => {
    const { unmount } = render(
      <Probe meta={resolveRouteSeo('/events')} />,
    );
    expect(document.title).toBe('Browse Events | EventIQ');
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute(
      'content',
      expect.stringMatching(/Browse upcoming/),
    );
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'index, follow',
    );
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${window.location.origin}/events`,
    );
    expect(document.head.querySelector('meta[property="og:title"]')).toHaveAttribute(
      'content',
      'Browse Events | EventIQ',
    );
    expect(document.head.querySelector('meta[property="og:url"]')).toHaveAttribute(
      'content',
      `${window.location.origin}/events`,
    );
    expect(document.head.querySelector('meta[name="twitter:title"]')).toHaveAttribute(
      'content',
      'Browse Events | EventIQ',
    );
    unmount();
    expect(document.title).toBe('EventIQ');
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  it('private route emits noindex, nofollow; dynamic meta wins over route meta', () => {
    const { rerender } = render(<Probe meta={resolveRouteSeo('/dashboard')} />);
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    rerender(
      <Probe
        meta={{
          title: 'Lagos Jazz Night | EventIQ',
          description: 'A night of jazz.',
          canonicalPath: '/events/5',
          robots: 'index, follow',
          image: 'https://example.com/jazz.jpg',
        }}
      />,
    );
    expect(document.title).toBe('Lagos Jazz Night | EventIQ');
    expect(document.head.querySelector('meta[property="og:image"]')).toHaveAttribute(
      'content',
      'https://example.com/jazz.jpg',
    );
    expect(document.head.querySelector('meta[name="twitter:card"]')).toHaveAttribute(
      'content',
      'summary_large_image',
    );
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${window.location.origin}/events/5`,
    );
  });

  it('page meta survives the route hook re-running (slug replace navigation)', () => {
    // App (priority 0) + event page (default priority) mounted together,
    // as on /events/5 before the canonical slug-id replace. The replace
    // changes location, so App's route meta re-runs with the slug path;
    // it must not clobber the event title/canonical/og:url.
    const pageMeta: SeoMeta = {
      title: 'Lagos Jazz Night | EventIQ',
      description: 'A night of jazz.',
      canonicalPath: '/events/lagos-jazz-night-5',
      robots: 'index, follow',
    };
    const { rerender, unmount } = render(
      <>
        <Probe meta={resolveRouteSeo('/events/5')} priority={0} />
        <Probe meta={pageMeta} />
      </>,
    );
    expect(document.title).toBe('Lagos Jazz Night | EventIQ');
    rerender(
      <>
        <Probe meta={resolveRouteSeo('/events/lagos-jazz-night-5')} priority={0} />
        <Probe meta={pageMeta} />
      </>,
    );
    expect(document.title).toBe('Lagos Jazz Night | EventIQ');
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${window.location.origin}/events/lagos-jazz-night-5`,
    );
    expect(document.head.querySelector('meta[property="og:url"]')).toHaveAttribute(
      'content',
      `${window.location.origin}/events/lagos-jazz-night-5`,
    );
    // Page leaves, route meta takes over again; both leave, defaults return.
    rerender(<Probe meta={resolveRouteSeo('/events/lagos-jazz-night-5')} priority={0} />);
    expect(document.title).toBe('Event Details | EventIQ');
    unmount();
    expect(document.title).toBe('EventIQ');
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
  });

  it('null meta leaves existing tags untouched', () => {
    render(<Probe meta={null} />);
    expect(document.title).toBe('EventIQ');
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });
});

describe('index.html defaults + robots.txt', () => {
  it('index.html carries default OG/Twitter/canonical/robots placeholders', () => {
    const html = readFileSync(resolve(frontendRoot, 'index.html'), 'utf8');
    for (const needle of [
      '<link rel="canonical" href="/" />',
      'property="og:site_name" content="EventIQ"',
      'property="og:type" content="website"',
      'property="og:title"',
      'property="og:description"',
      'property="og:url"',
      'property="og:image"',
      'name="twitter:card"',
      'name="twitter:title"',
      'name="twitter:description"',
      'name="twitter:image"',
      'name="robots" content="index, follow"',
      'name="description"',
    ]) {
      expect(html, needle).toContain(needle);
    }
  });

  it('robots.txt allows public, disallows private + /api, references sitemap', () => {
    const robots = readFileSync(resolve(frontendRoot, 'public/robots.txt'), 'utf8');
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('Disallow: /api/');
    // Every private prefix in the resolver is disallowed for crawlers too.
    for (const prefix of PRIVATE_PREFIXES) {
      expect(robots, prefix).toContain(`Disallow: ${prefix}`);
    }
    // Login/register must stay crawlable so their noindex,follow is readable.
    expect(robots).not.toContain('Disallow: /login');
    expect(robots).not.toContain('Disallow: /register');
    expect(robots).toContain('Sitemap: /sitemap.xml');
    expect(robots).toMatch(/Phase 2/);
  });

  it('App applies the shared hook for the current route', () => {
    const app = readFileSync(resolve(frontendRoot, 'src/App.jsx'), 'utf8');
    expect(app).toContain("from './lib/seo'");
    expect(app).toContain('useSeo(resolveRouteSeo(location.pathname), 0)');
  });
});
