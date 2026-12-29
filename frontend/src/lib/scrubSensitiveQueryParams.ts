/**
 * Remove credential-bearing query params (password-reset / email-verify
 * tokens, email addresses) from the address bar via history.replaceState
 * as soon as the landing page has captured them, so they do not leak
 * into analytics pageviews, referrers, screenshots or shared URLs.
 * Other params and the hash are preserved. Never throws.
 */
export function scrubSensitiveQueryParams(
  params: readonly string[] = ['token', 'email'],
): void {
  try {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    let changed = false;
    for (const param of params) {
      if (url.searchParams.has(param)) {
        url.searchParams.delete(param);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch {
    // Scrubbing is best-effort; analytics URL sanitisation is the backstop.
  }
}
