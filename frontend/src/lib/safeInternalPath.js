/**
 * Only same-origin absolute paths may be navigated to from an
 * untrusted payload (notification data, post-login `from`, deep-link
 * recovery). Anything else — external URLs, protocol-relative //host,
 * backslash tricks, javascript: schemes, relative paths — returns
 * null so a crafted value can never send a signed-in user off-site
 * or into a script URL.
 */
export function safeInternalPath(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (trimmed.includes('\\')) return null;
  if ([...trimmed].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  try {
    const parsed = new URL(trimmed, 'https://eventiq.invalid');
    if (parsed.origin !== 'https://eventiq.invalid') return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
