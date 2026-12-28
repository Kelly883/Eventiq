// Stale-design self-heal.
//
// Problem: a returning visitor's browser (or the static host's default
// caching, when the render.yaml header rules were never applied to the
// manually-created Render service) can serve the previous deploy's
// index.html on first visit; only a manual reload shows the new design,
// because the old HTML references the old hashed bundles.
//
// Fix: every production build embeds a build id in index.html
// (<meta name="eventiq-build">, injected by vite.config.js) and emits
// /version.json with the same id. On boot we fetch version.json with
// cache:'no-store' plus a cache-busting query. If the ids differ, this
// page came from a stale cached HTML copy, so we replace-navigate once
// to the same URL with a __ei_v=<buildId> cache-buster, which forces a
// fresh HTML fetch. A sessionStorage guard keyed by build id prevents
// reload loops if the CDN still serves the old HTML; the buster param
// is stripped from the address bar once the fresh build is running.

export const BUILD_META_NAME = 'eventiq-build';
export const BUSTER_PARAM = '__ei_v';
const GUARD_KEY = 'eventiq-build-reload-attempted';

export function embeddedBuildId(doc = document) {
  return doc.querySelector(`meta[name="${BUILD_META_NAME}"]`)?.getAttribute('content') || null;
}

export function withBuster(href, buildId) {
  const url = new URL(href);
  url.searchParams.set(BUSTER_PARAM, buildId);
  return url.toString();
}

export function withoutBuster(href) {
  const url = new URL(href);
  url.searchParams.delete(BUSTER_PARAM);
  return url.toString();
}

// Pure decision, unit-tested: reload only when both ids are known,
// they differ, and we have not already attempted this exact build.
export function shouldReloadForBuild({ embedded, latest, attempted }) {
  if (!embedded || !latest) return false;
  if (embedded === latest) return false;
  if (attempted === latest) return false;
  return true;
}

export async function ensureFreshBuild({
  doc = document,
  loc = window.location,
  storage = window.sessionStorage,
  fetchFn = window.fetch?.bind(window),
  isProd = import.meta.env.PROD,
} = {}) {
  if (!isProd || !fetchFn) return 'skipped';

  const embedded = embeddedBuildId(doc);

  // Fresh build already running behind a buster URL: clean the URL.
  const buster = new URL(loc.href).searchParams.get(BUSTER_PARAM);
  if (buster && buster === embedded) {
    window.history.replaceState(null, '', withoutBuster(loc.href));
    return 'fresh';
  }

  let latest = null;
  try {
    const res = await fetchFn(`/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) return 'unavailable';
    latest = (await res.json())?.buildId || null;
  } catch {
    return 'unavailable'; // offline / host hiccup: never block boot
  }

  let attempted = null;
  try { attempted = storage.getItem(GUARD_KEY); } catch { /* private mode */ }

  if (!shouldReloadForBuild({ embedded, latest, attempted })) return 'fresh';

  try { storage.setItem(GUARD_KEY, latest); } catch { /* ignore */ }
  loc.replace(withBuster(loc.href, latest));
  return 'reloading';
}
