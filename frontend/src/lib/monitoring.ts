/**
 * PRD 302/309 error monitoring — env-gated, optional-dependency Sentry.
 *
 * Honest contract (no fake reporting):
 * - Without VITE_SENTRY_DSN every call is a no-op returning false.
 *   Nothing is queued, sent, or claimed to be logged anywhere.
 * - With a DSN, @sentry/react is loaded via dynamic import. The package
 *   is deliberately NOT a hard dependency: the build succeeds without
 *   it, and if a DSN is set but the package was never installed we warn
 *   once in the console and keep returning false (owner step: install
 *   @sentry/react, then set VITE_SENTRY_DSN).
 * - Errors captured while the SDK is still loading are buffered (max
 *   20) and flushed once it initialises, so early crashes are not lost.
 */

export interface MonitoringContext {
  /** Feature area, e.g. 'fraud', 'analytics', 'error-boundary'. */
  area?: string;
  [key: string]: unknown;
}

interface SentryLike {
  init: (options: Record<string, unknown>) => void;
  captureException: (error: unknown, hint?: Record<string, unknown>) => string;
  captureMessage: (message: string, hint?: Record<string, unknown>) => string;
}

const MAX_BUFFERED = 20;

// Audit #94: nothing leaves for the error service unscrubbed. Raw
// Axios errors/URLs can carry reset/verify tokens, Authorization
// headers and emails; caller context extras are arbitrary. Scrubbing
// runs at capture time (sanitized error + context) AND in the SDK's
// beforeSend/beforeBreadcrumb hooks, which also cover breadcrumbs
// and request data the SDK attaches itself.
// Key segments (camelCase/snake_case split) that mark a value as
// sensitive. Segment matching avoids redacting e.g. "author" for
// "auth" or "status_code" for "code", while catching otp/pin/cvv/
// account_number/bvn/nin/dob/address-style keys the old substring
// regex missed (audit #94 residual: scrub keys).
const SENSITIVE_SEGMENTS = new Set([
  'authorization', 'auth', 'cookie', 'token', 'password', 'passwd',
  'secret', 'email', 'phone', 'mobile', 'credential', 'credentials',
  'session', 'otp', 'pin', 'cvv', 'cvc', 'bvn', 'nin', 'dob',
  'address', 'bearer', 'jwt', 'private', 'dsn', 'account', 'card',
  'birth', 'ssn', 'signature',
]);
const SENSITIVE_JOINED = [
  'apikey', 'querystring', 'verificationcode', 'resetcode',
  'accesstoken', 'refreshtoken', 'securitycode', 'recoverycode',
];

function isSensitiveKey(key: string): boolean {
  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (segments.some((seg) => SENSITIVE_SEGMENTS.has(seg))) return true;
  const joined = segments.join('');
  return SENSITIVE_JOINED.some((needle) => joined.includes(needle));
}

export function scrubMonitoringString(value: string): string {
  return value
    // URLs: drop query + fragment (reset/verify tokens live there)
    // and redact long token-like path segments.
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
      try {
        const parsed = new URL(url);
        const path = parsed.pathname.split('/')
          .map((seg) => (seg.length >= 24 ? '[redacted]' : seg)).join('/');
        return `${parsed.origin}${path}`;
      } catch {
        return '[redacted-url]';
      }
    })
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, 'Basic [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted-jwt]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    // key=value / key: value / "key": "value" for sensitive keys.
    .replace(
      /("?(?:token|password|passwd|secret|api[_-]?key|authorization|cookie|otp|pin|cvv|bvn|nin|account[_-]?number|verification[_-]?code|reset[_-]?code)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s&,;}\]]+)/gi,
      '$1[redacted]',
    );
}

const MAX_SCRUB_DEPTH = 6;
const MAX_SCRUB_ENTRIES = 50;

export function scrubMonitoringValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubMonitoringString(value);
  if (value === null || typeof value !== 'object') return value;
  // Audit #94 residual: beyond the depth cap the old code returned
  // the RAW object, so deeply nested secrets (and circular
  // structures) reached Sentry unscrubbed. Truncate instead.
  if (depth > MAX_SCRUB_DEPTH) return '[redacted-depth]';
  if (Array.isArray(value)) {
    return value.slice(0, MAX_SCRUB_ENTRIES).map((v) => scrubMonitoringValue(v, depth + 1));
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_SCRUB_ENTRIES)
      .map(([k, v]) => [
        k,
        isSensitiveKey(k) ? '[redacted]' : scrubMonitoringValue(v, depth + 1),
      ]),
  );
}

/** Clone an error with scrubbed message/stack; raw Axios payloads
 * (config/response/request with headers + URLs) never pass through. */
function sanitizeError(error: unknown): Error {
  const rawMessage = error instanceof Error
    ? error.message
    : (typeof error === 'string'
      ? error
      : String((error as { message?: unknown })?.message ?? 'Unknown error'));
  const clean = new Error(scrubMonitoringString(rawMessage));
  if (error instanceof Error) {
    clean.name = scrubMonitoringString(error.name || 'Error');
    if (error.stack) clean.stack = scrubMonitoringString(error.stack);
  }
  return clean;
}

function scrubSentryEvent<T>(event: T): T {
  return scrubMonitoringValue(event) as T;
}

let sentry: SentryLike | null = null;
let initStarted = false;
let warnedMissingPackage = false;
const buffered: Array<{ error: unknown; context?: MonitoringContext }> = [];

function dsn(): string {
  const value = import.meta.env.VITE_SENTRY_DSN;
  return typeof value === 'string' ? value.trim() : '';
}

/** True only when a DSN is configured (reporting may still be loading). */
export function monitoringConfigured(): boolean {
  return dsn() !== '';
}

/** True once the SDK actually loaded and initialised. */
export function monitoringActive(): boolean {
  return sentry !== null;
}

function hintFor(context?: MonitoringContext): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const { area, ...extra } = context;
  return {
    ...(area ? { tags: { area: scrubMonitoringString(String(area)) } } : {}),
    ...(Object.keys(extra).length
      ? { extra: scrubMonitoringValue(extra) as Record<string, unknown> }
      : {}),
  };
}

/**
 * Start loading the SDK if a DSN is configured. Safe to call repeatedly;
 * resolves true when monitoring is active, false when disabled/absent.
 */
export async function initMonitoring(): Promise<boolean> {
  if (sentry) return true;
  const configuredDsn = dsn();
  if (!configuredDsn) return false;
  if (initStarted) return false;
  initStarted = true;
  try {
    // Variable specifier + @vite-ignore: optional dependency. Rollup
    // must not try to resolve it at build time when it is not installed.
    const specifier = '@sentry/react';
    const mod = (await import(/* @vite-ignore */ specifier)) as SentryLike;
    mod.init({
      dsn: configuredDsn,
      environment: import.meta.env.MODE,
      // Errors only; no performance tracing quota burn by default.
      tracesSampleRate: 0,
      // Audit #94: no default PII, and every event/breadcrumb the
      // SDK assembles (request URL/headers, navigation crumbs) is
      // scrubbed before transmission.
      sendDefaultPii: false,
      beforeSend: (event: unknown) => scrubSentryEvent(event),
      beforeBreadcrumb: (breadcrumb: unknown) => scrubSentryEvent(breadcrumb),
    });
    sentry = mod;
    for (const item of buffered.splice(0)) {
      sentry.captureException(sanitizeError(item.error), hintFor(item.context));
    }
    return true;
  } catch {
    if (!warnedMissingPackage) {
      warnedMissingPackage = true;
      console.warn(
        '[monitoring] VITE_SENTRY_DSN is set but @sentry/react is not installed — ' +
          'error reporting is DISABLED. Install @sentry/react to enable it.',
      );
    }
    buffered.length = 0;
    return false;
  }
}

/**
 * Report an error. Returns true when it was handed to Sentry (or
 * buffered for the in-flight SDK load), false when monitoring is
 * disabled — callers must not claim the error was logged on false.
 */
export function captureException(error: unknown, context?: MonitoringContext): boolean {
  if (!monitoringConfigured()) return false;
  // Keep the HTTP status (diagnostic, not sensitive) without
  // handing the raw Axios error to the SDK.
  const status = (error as { response?: { status?: number } })?.response?.status;
  const mergedContext = status !== undefined && context?.status === undefined
    ? { ...context, status }
    : context;
  if (sentry) {
    sentry.captureException(sanitizeError(error), hintFor(mergedContext));
    return true;
  }
  if (!initStarted) void initMonitoring();
  if (buffered.length < MAX_BUFFERED) buffered.push({ error, context: mergedContext });
  return true;
}

export function captureMessage(message: string, context?: MonitoringContext): boolean {
  if (!monitoringConfigured()) return false;
  if (sentry) {
    sentry.captureMessage(scrubMonitoringString(message), hintFor(context));
    return true;
  }
  return captureException(new Error(message), context);
}

/**
 * Report only unexpected failures: 5xx and network errors (no response).
 * Expected client errors (401/403/404/422/429) are handled in the UI and
 * would only add noise to monitoring. Returns captureException's result.
 */
export function captureUnexpected(error: unknown, context?: MonitoringContext): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status !== undefined && status < 500) return false;
  return captureException(error, context);
}

/** Test seam: reset module state between cases. */
export function __resetMonitoringForTests(): void {
  sentry = null;
  initStarted = false;
  warnedMissingPackage = false;
  buffered.length = 0;
}
