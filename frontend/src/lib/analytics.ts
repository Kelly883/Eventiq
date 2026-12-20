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
  'user_id', 'userid', 'userId', 'distinct_id', 'order_id', 'orderId',
]);
function sanitize(properties?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!properties) return properties;
  return Object.fromEntries(
    Object.entries(properties).filter(([k]) => !SENSITIVE_KEYS.has(k)),
  );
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
    track_pageview: true,
    persistence: 'localStorage',
    debug: import.meta.env.DEV,
  });

  initialized = true;
}

/**
 * Track an event. Silently no-ops if Mixpanel was never initialized
 * (e.g. missing token), so call sites don't need to guard every call.
 */
export function track(eventName: string, properties?: Record<string, unknown>): void {
  if (!initialized) return;
  mixpanel.track(eventName, sanitize(properties));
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

export { mixpanel };
