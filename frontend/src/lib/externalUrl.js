/**
 * Allowlists for server-supplied URLs the SPA navigates to with
 * window.location. A compromised/misconfigured backend response (or a
 * MITM on a non-TLS hop) must not be able to bounce a buyer to a
 * look-alike payment page or a script URL.
 */

const GATEWAY_HOST_SUFFIXES = ['paystack.com', 'paystack.co', 'flutterwave.com'];

function parseUrl(url) {
  if (typeof url !== 'string' || url.trim() === '') return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Hosted-checkout redirect: https on a Paystack/Flutterwave host only. */
export function isAllowedGatewayUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed || parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return GATEWAY_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

/** Bank authorization (open_url) link: any https host, nothing else. */
export function isSafeHttpsUrl(url) {
  const parsed = parseUrl(url);
  return Boolean(parsed && parsed.protocol === 'https:');
}

/**
 * Wallet-pass download URL. The backend mints it on its own origin
 * (APP_URL, i.e. the API origin — not a gateway host), so allow https
 * on the SPA origin or an explicitly supplied API origin. Plain http
 * is accepted only for localhost dev origins.
 */
export function isAllowedPassUrl(url, allowedOrigins = []) {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  const origins = new Set(allowedOrigins.filter(Boolean));
  if (typeof window !== 'undefined' && window.location?.origin) {
    origins.add(window.location.origin);
  }
  if (!origins.has(parsed.origin)) return false;
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:'
    && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
}
