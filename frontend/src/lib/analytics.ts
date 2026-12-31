/// <reference types="vite/client" />
import mixpanel from 'mixpanel-browser';

const token = import.meta.env.VITE_MIXPANEL_TOKEN;
let initialized = false;

// PRD 282: never expose the SDK globally (console access could send
// arbitrary properties), and never send sensitive data to Mixpanel —
// no user ids, emails, names, or revenue amounts. Properties are
// stripped against this denylist at the single choke point below.
const SENSITIVE_KEYS = new Set([
  'email', 'name', 'phone', 'price', 'revenue', 'amount', 'total',
  'user_id', 'userid', 'distinct_id', 'order_id', 'orderid',
  'event_id', 'eventid', 'ticket_id', 'ticketid', 'token', 'password',
]);
function sanitize(properties?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!properties) return properties;
  // Case-insensitive + recursive: nested objects/variants must not
  // smuggle sensitive keys past the choke point.
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([k]) => !SENSITIVE_KEYS.has(k.toLowerCase()))
          .map(([k, v]) => [k, clean(v)]),
      );
    }
    return value;
  };
  return clean(properties) as Record<string, unknown>;
}

// Audit #93: ids embedded in the pathname (/my-tickets/<ticketId>,
// /organizer/events/<eventId>/analytics, /events/<slug>) bypassed
// the SENSITIVE_KEYS property denylist. Paths are sent as route
// templates: a segment following an id-bearing parent, or any
// id-like segment (numeric, UUID, long hex/token, date), becomes
// ':id'. Known static route words are preserved so pageviews stay
// distinguishable.
const ID_BEARING_PARENTS = new Set([
  'events', 'my-tickets', 'analytics', 'check-in', 'category', 'o',
  'order', 'organizer', 'settlements', 'tier', 'day', 'tickets',
  'ticket', 'payouts', 'users', 'user',
]);
const STATIC_SEGMENTS = new Set([
  'events', 'organizer', 'ticketing', 'pricing', 'analytics',
  'detailed', 'inventory', 'adjust', 'bulk', 'delivery',
  'refund-request', 'refund-status', 'status', 'confirmation',
  'calendar', 'day', 'category', 'my-tickets', 'check-in', 'venue',
  'settlements', 'tier', 'edit', 'o', 'order', 'dashboard', 'admin',
  'login', 'register', 'profile', 'settings', 'new', 'create',
]);
function isIdLikeSegment(segment: string): boolean {
  return /^\d+$/.test(segment)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)
    || /^[0-9a-f]{16,}$/i.test(segment)
    || /^\d{4}-\d{2}-\d{2}$/.test(segment)
    || segment.length >= 32;
}
export function templatedPath(pathname: string): string {
  const segments = pathname.split('/');
  return segments.map((segment, i) => {
    if (segment === '' || STATIC_SEGMENTS.has(segment)) return segment;
    const parent = segments[i - 1] ?? '';
    if (ID_BEARING_PARENTS.has(parent) || isIdLikeSegment(segment)) return ':id';
    // Unknown word in an unknown position could be a slug/code;
    // only top-level static-looking words are kept verbatim.
    return i <= 1 && /^[a-z][a-z-]*$/.test(segment) ? segment : ':id';
  }).join('/');
}

/** Origin + templated path only: query strings can carry reset/verify
 * tokens and emails, and the SDK's default $current_url includes
 * them verbatim; raw pathnames carry ticket/event ids (audit #93). */
export function sanitizedCurrentUrl(): string {
  try {
    return `${window.location.origin}${templatedPath(window.location.pathname)}`;
  } catch {
    return '';
  }
}

/**
 * Initialize Mixpanel once, at app startup. Safe to call multiple times.
 * No-ops (with a console warning) if no token is configured, so local/dev
 * environments without a token don't throw.
 */
export function initAnalytics(): void {
  if (initialized) return;

  if (!token) {
    console.warn(
      '[analytics] VITE_MIXPANEL_TOKEN is not set — Mixpanel tracking is disabled.'
    );
    return;
  }

  mixpanel.init(token, {
    // Auto pageview OFF: even 'url-with-path' only changes the SDK's
    // change-detection key — $current_url / current_url_search still
    // carry the full query (reset/verify tokens). The manual pageview
    // below sends a query-free URL; track_pageview:true only ever
    // fired on page load, so this is behaviour-equivalent.
    track_pageview: false,
    // Pin off remote-configurable collection: autocapture/session
    // recording/IP geo must not be enableable from the Mixpanel
    // project settings alone.
    autocapture: false,
    record_sessions_percent: 0,
    ip: false,
    persistence: 'localStorage',
    debug: import.meta.env.DEV,
  });

  initialized = true;
  trackPageView();
}

/** Manual $mp_web_page_view with a sanitized (query-free) URL. */
export function trackPageView(): void {
  if (!initialized) return;
  mixpanel.track('$mp_web_page_view', {
    $current_url: sanitizedCurrentUrl(),
    current_url_path: templatedPath(window.location.pathname),
    current_url_search: '',
    current_domain: window.location.hostname,
    current_url_protocol: window.location.protocol,
  });
}

/**
 * Track an event. Silently no-ops if Mixpanel was never initialized
 * (e.g. missing token), so call sites don't need to guard every call.
 */
export function track(eventName: string, properties?: Record<string, unknown>): void {
  if (!initialized) return;
  // Override the SDK default $current_url (full href incl. query) on
  // every event, not just pageviews.
  mixpanel.track(eventName, { ...sanitize(properties), $current_url: sanitizedCurrentUrl() });
}

/**
 * Specifically tracks a ticket purchase event with metadata.
 */
export function trackTicketPurchased(tierName: string, _price?: number, timestamp: string | Date = new Date()): void {
  // PRD 282: price/revenue must not leave the app via Mixpanel.
  track('ticket_purchased', {
    tier: tierName,
    timestamp: typeof timestamp === 'string' ? timestamp : timestamp.toISOString(),
  });
}

export function identify(_userId?: string): void {
  // PRD 282: user ids must not be sent to Mixpanel; events stay
  // anonymous. Kept as a no-op so call sites need no change.
}

export function setUserProperties(properties: Record<string, unknown>): void {
  if (!initialized) return;
  mixpanel.people.set(sanitize(properties) ?? {});
}

