import { useEffect, useRef } from 'react';

/**
 * Phase 1 SEO: one shared hook + one route resolver.
 *
 * App.jsx calls `useSeo(resolveRouteSeo(location.pathname), 0)` so EVERY
 * route (public and private) gets a title/description/canonical/robots
 * value without each page opting in. Pages with dynamic data (event
 * detail) call `useSeo(...)` again at the default priority (1); the
 * higher-priority entry wins, and its cleanup restores the route-level
 * values. Priority (not effect order) decides, so a route change that
 * re-runs App's hook — e.g. the event page replacing a legacy
 * /events/{id} address with its canonical slug-id URL — can never
 * clobber the page-level title/meta with the generic route values.
 *
 * Canonical/OG URLs are absolutised against VITE_SITE_URL when set, else
 * the current origin. Set VITE_SITE_URL to the production frontend origin
 * before launch so preview/staging hosts never emit themselves as canonical.
 * Query strings and hashes are never part of a canonical URL, so filtered
 * variants (e.g. /events?category=music) consolidate onto /events.
 */

export type RobotsDirective = 'index, follow' | 'noindex, follow' | 'noindex, nofollow';

export interface SeoMeta {
  title: string;
  description: string;
  /** Path (no query/hash) used for canonical + og:url. Defaults to current pathname. */
  canonicalPath?: string;
  robots?: RobotsDirective;
  /** Absolute URL or root-relative path. Defaults to the brand placeholder. */
  image?: string;
  type?: string;
}

export const SITE_NAME = 'EventIQ';
export const DEFAULT_TITLE = 'EventIQ — Discover Events & Buy Tickets';
export const DEFAULT_DESCRIPTION =
  'Discover concerts, festivals, comedy, sports and conferences on EventIQ — or host your own event and sell tickets from day one.';
// Placeholder social image: replace with a 1200x630 PNG/JPG before launch;
// most scrapers ignore SVG og:images.
export const DEFAULT_IMAGE = '/brand/eventiq-logo-light.svg';

const INDEX: RobotsDirective = 'index, follow';
const NOINDEX_FOLLOW: RobotsDirective = 'noindex, follow';
const NOINDEX_NOFOLLOW: RobotsDirective = 'noindex, nofollow';

/** Public, indexable routes: unique title + description each. */
const PUBLIC_ROUTES: Record<string, { title: string; description: string }> = {
  '/': { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  '/events': {
    title: 'Browse Events | EventIQ',
    description:
      'Browse upcoming concerts, festivals, comedy shows, sports and conferences on EventIQ and buy tickets in minutes.',
  },
  '/events/calendar': {
    title: 'Event Calendar | EventIQ',
    description:
      'See what is on by date with the EventIQ event calendar — concerts, festivals, comedy, sports and conferences near you.',
  },
  '/about': {
    title: 'About EventIQ | EventIQ',
    description:
      'EventIQ helps people discover events and helps organizers sell tickets, manage check-in and get paid — all in one place.',
  },
  '/contact': {
    title: 'Contact Us | EventIQ',
    description:
      'Get in touch with the EventIQ team for help with tickets, organizing an event, or anything else.',
  },
  '/help': {
    title: 'Help Centre | EventIQ',
    description:
      'Answers about buying tickets, refunds, organizing events and managing your EventIQ account.',
  },
  '/trust': {
    title: 'Trust & Safety | EventIQ',
    description:
      'How EventIQ keeps buyers and organizers safe: verified organizers, secure payments and protected ticket delivery.',
  },
  '/terms': {
    title: 'Terms of Service | EventIQ',
    description: 'The terms that govern using EventIQ to discover events, buy tickets and host events.',
  },
  '/refund-policy': {
    title: 'Refund Policy | EventIQ',
    description:
      'When EventIQ tickets can be refunded, how to request a refund, and how long refunds take.',
  },
};

/** Auth entry points: crawlable so links are followed, never indexed. */
const NOINDEX_FOLLOW_ROUTES: Record<string, { title: string; description: string }> = {
  '/login': {
    title: 'Log In | EventIQ',
    description: 'Log in to EventIQ to see your tickets, favorites and events.',
  },
  '/register': {
    title: 'Create Account | EventIQ',
    description: 'Create a free EventIQ account to buy tickets and host your own events.',
  },
};

/**
 * Private/tokenised prefixes: noindex, nofollow. Keep in sync with
 * public/robots.txt Disallow list.
 */
export const PRIVATE_PREFIXES = [
  '/dashboard',
  '/my-tickets',
  '/settings',
  '/checkout',
  '/cart',
  '/admin',
  '/admin-register',
  '/organizer',
  '/venue',
  '/venue-scan',
  '/check-in',
  '/developer',
  '/notifications',
  '/favorites',
  '/offline-tickets',
  '/offline-sync-settings',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
  '/order',
  '/analytics',
  '/my',
  '/profile',
  '/access-denied',
] as const;

const PRIVATE_TITLES: Record<string, string> = {
  '/forgot-password': 'Forgot Password',
  '/reset-password': 'Reset Password',
  '/verify-email': 'Verify Email',
  '/admin-register': 'Admin Registration',
  '/access-denied': 'Access Denied',
};

function normalizePath(pathname: string): string {
  const path = (pathname || '/').split(/[?#]/)[0];
  if (path.length > 1 && path.endsWith('/')) return path.replace(/\/+$/, '');
  return path || '/';
}

function humanize(path: string): string {
  const words = path
    .split('/')
    .filter(Boolean)
    .filter((seg) => !/^\d+$/.test(seg))
    .flatMap((seg) => seg.split('-'))
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return words.length ? words.join(' ') : SITE_NAME;
}

export function resolveRouteSeo(pathname: string): SeoMeta {
  const path = normalizePath(pathname);

  const pub = PUBLIC_ROUTES[path];
  if (pub) return { ...pub, canonicalPath: path, robots: INDEX };

  const auth = NOINDEX_FOLLOW_ROUTES[path];
  if (auth) return { ...auth, canonicalPath: path, robots: NOINDEX_FOLLOW };

  // Dynamic public routes. Event detail refines these once data loads
  // (EventDetailPage calls useSeo with the event's own title/image).
  if (/^\/events\/category\/[^/]+$/.test(path)) {
    return {
      title: 'Events by Category | EventIQ',
      description: 'Browse events by category on EventIQ and buy tickets in minutes.',
      canonicalPath: '/events',
      robots: INDEX,
    };
  }
  if (/^\/events\/calendar\/day\/[^/]+$/.test(path)) {
    return { ...PUBLIC_ROUTES['/events/calendar'], canonicalPath: '/events/calendar', robots: INDEX };
  }
  if (/^\/events\/[^/]+$/.test(path)) {
    return {
      title: 'Event Details | EventIQ',
      description: 'Event details, ticket prices and availability on EventIQ.',
      canonicalPath: path,
      robots: INDEX,
    };
  }
  if (/^\/o\/[^/]+$/.test(path)) {
    return {
      title: 'Organizer Profile | EventIQ',
      description: 'See upcoming events from this organizer on EventIQ and buy tickets.',
      canonicalPath: path,
      robots: INDEX,
    };
  }

  const isPrivate = PRIVATE_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
  if (isPrivate) {
    const label = PRIVATE_TITLES[path] ?? humanize(path);
    return {
      title: `${label} | EventIQ`,
      description: `${label} — private area of your EventIQ account.`,
      canonicalPath: path,
      robots: NOINDEX_NOFOLLOW,
    };
  }

  // Unknown path (SPA 404): keep it out of the index, still follow links out.
  return {
    title: 'Page Not Found | EventIQ',
    description: 'This page could not be found on EventIQ. Browse upcoming events instead.',
    canonicalPath: path,
    robots: NOINDEX_FOLLOW,
  };
}

function siteOrigin(): string {
  const configured = (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_SITE_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return typeof window !== 'undefined' ? window.location.origin : '';
}

function absoluteUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const origin = siteOrigin();
  return origin ? `${origin}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}` : pathOrUrl;
}

/** Set (or create) a head tag; returns a restore function. */
function setTag(
  selector: string,
  create: () => HTMLElement,
  attributes: Record<string, string>,
): () => void {
  let tag = document.head.querySelector<HTMLElement>(selector);
  const created = !tag;
  if (!tag) {
    tag = create();
    document.head.appendChild(tag);
  }
  const previous: Record<string, string | null> = {};
  Object.entries(attributes).forEach(([name, value]) => {
    previous[name] = tag!.getAttribute(name);
    tag!.setAttribute(name, value);
  });
  return () => {
    if (created) {
      tag!.remove();
      return;
    }
    Object.entries(previous).forEach(([name, value]) => {
      if (value == null) tag!.removeAttribute(name);
      else tag!.setAttribute(name, value);
    });
  };
}

const metaTag = (key: 'name' | 'property', value: string, content: string) =>
  setTag(`meta[${key}="${value}"]`, () => document.createElement('meta'), {
    [key]: value,
    content,
  });

interface ResolvedSeo {
  title: string;
  description: string;
  canonicalPath?: string;
  robots: RobotsDirective;
  image: string;
  type: string;
}

interface SeoEntry {
  id: number;
  priority: number;
  seq: number;
  meta: ResolvedSeo;
}

// All live useSeo entries; only the highest-priority one (latest on a
// tie) is applied to the head. Re-applying always restores the previous
// application first, so the baseline captured is the index.html defaults.
const seoEntries: SeoEntry[] = [];
let nextSeoId = 0;
let nextSeoSeq = 0;
let restoreApplied: (() => void) | null = null;

function applyTopSeo(): void {
  if (restoreApplied) {
    restoreApplied();
    restoreApplied = null;
  }
  const top = seoEntries.reduce<SeoEntry | null>(
    (best, entry) =>
      !best
      || entry.priority > best.priority
      || (entry.priority === best.priority && entry.seq > best.seq)
        ? entry
        : best,
    null,
  );
  if (!top) return;
  const { title, description, canonicalPath, robots, image, type } = top.meta;
  const canonical = absoluteUrl(
    canonicalPath ?? normalizePath(window.location.pathname),
  );
  const imageUrl = absoluteUrl(image);
  const previousTitle = document.title;
  document.title = title;
  const restores = [
    metaTag('name', 'description', description),
    metaTag('name', 'robots', robots),
    setTag('link[rel="canonical"]', () => document.createElement('link'), {
      rel: 'canonical',
      href: canonical,
    }),
    metaTag('property', 'og:site_name', SITE_NAME),
    metaTag('property', 'og:type', type),
    metaTag('property', 'og:title', title),
    metaTag('property', 'og:description', description),
    metaTag('property', 'og:url', canonical),
    metaTag('property', 'og:image', imageUrl),
    metaTag(
      'name',
      'twitter:card',
      /\.(png|jpe?g|webp)(\?|$)/i.test(imageUrl) ? 'summary_large_image' : 'summary',
    ),
    metaTag('name', 'twitter:title', title),
    metaTag('name', 'twitter:description', description),
    metaTag('name', 'twitter:image', imageUrl),
  ];
  restoreApplied = () => {
    document.title = previousTitle;
    restores.forEach((restore) => restore());
  };
}

/**
 * Apply SEO meta for the current page. Pass null to leave the
 * route-level values (set by App) untouched, e.g. while data loads.
 * `priority` defaults to 1 (page-level); App's route-level call passes
 * 0 so page meta always wins while both are mounted. Previous values
 * are restored on unmount/change.
 */
export function useSeo(meta: SeoMeta | null | undefined, priority = 1): void {
  const title = meta?.title;
  const description = meta?.description;
  const canonicalPath = meta?.canonicalPath;
  const robots = meta?.robots ?? INDEX;
  const image = meta?.image ?? DEFAULT_IMAGE;
  const type = meta?.type ?? 'website';
  const idRef = useRef<number | undefined>(undefined);
  if (idRef.current === undefined) idRef.current = ++nextSeoId;
  const id = idRef.current;

  useEffect(() => {
    if (!title || !description) return undefined;
    seoEntries.push({
      id,
      priority,
      seq: ++nextSeoSeq,
      meta: { title, description, canonicalPath, robots, image, type },
    });
    applyTopSeo();
    return () => {
      const index = seoEntries.findIndex((entry) => entry.id === id);
      if (index >= 0) seoEntries.splice(index, 1);
      applyTopSeo();
    };
  }, [id, priority, title, description, canonicalPath, robots, image, type]);
}
