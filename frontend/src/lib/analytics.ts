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

/** Origin + path only: query strings can carry reset/verify tokens and
 * emails, and the SDK's default $current_url includes them verbatim. */
export function sanitizedCurrentUrl(): string {
  try {
    return `${window.location.origin}${window.location.pathname}`;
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
    current_url_path: window.location.pathname,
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

