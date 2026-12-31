/**
 * Canonical public event URLs: /events/{slug}-{id}
 *
 * The numeric id is the identity; the slug is descriptive only. Detail
 * routing resolves by the trailing id, so the legacy /events/{id} form
 * and any wrong/stale slug still load, then replace to the canonical
 * path built here from the loaded (publicly visible) event payload.
 *
 * Slug freeze note: when the API sends `slug` (EventPublicResource
 * already does), that value is authoritative and is used verbatim
 * (sanitized) — it is never re-derived from the title, so a title edit
 * does not churn the URL as long as the backend keeps the stored slug
 * frozen. Freezing/generating the stored slug on title change is a
 * backend concern; this slice makes no backend change. Title-derived
 * slugs are only a fallback for payloads that carry no slug (search
 * suggestions, favorites, dashboard rows); the detail page replaces
 * such a link with the API-slug canonical once the event loads.
 */

const MAX_SLUG_LENGTH = 80;

/** URL-safe slug from arbitrary text; '' when nothing usable remains. */
export function slugifyEventText(value) {
  if (value == null) return '';
  const slug = String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip combining diacritics
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug;
}

/**
 * Slug for an event-like object: API slug first (frozen), then a
 * title-derived fallback, then the neutral 'event'.
 */
export function eventSlug(event) {
  const id = event?.id;
  let slug = slugifyEventText(event?.slug);
  // A stored slug that already carries the id suffix must not double it.
  if (slug && id != null && slug.endsWith(`-${id}`)) {
    slug = slug.slice(0, -String(id).length - 1).replace(/-+$/g, '');
  }
  if (!slug) slug = slugifyEventText(event?.title || event?.name);
  if (slug && id != null && slug.endsWith(`-${id}`)) {
    slug = slug.slice(0, -String(id).length - 1).replace(/-+$/g, '');
  }
  return slug || 'event';
}

/**
 * Canonical public path for an event-like object ({ id, slug?, title? })
 * or a bare id plus optional slug/title text. Returns '/events' when
 * there is no usable id, so a broken row never links to /events/undefined.
 */
export function eventPath(event, slugOrTitle) {
  const isObject = event != null && typeof event === 'object';
  const id = isObject ? event.id : event;
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return '/events';
  const slug = isObject
    ? eventSlug(event)
    : slugifyEventText(slugOrTitle) || 'event';
  const cleanSlug = slug.endsWith(`-${numericId}`)
    ? slug.slice(0, -String(numericId).length - 1).replace(/-+$/g, '') || 'event'
    : slug;
  return `/events/${cleanSlug}-${numericId}`;
}

/**
 * Resolve a /events/:eventId route param to the numeric event id.
 * Accepts the legacy bare id ('13'), the canonical slug-id form
 * ('lagos-sunset-live-13') and any wrong slug ending in '-{id}'.
 * Returns null when no trailing positive id exists (e.g. 'calendar'
 * is its own route; 'no-such-event' is not-found without an API call).
 */
export function parseEventIdParam(param) {
  if (param == null) return null;
  const text = String(param).trim();
  const match = /^(?:.*-)?(\d+)$/.exec(text);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** True when `pathname` is already the canonical path for `event`. */
export function isCanonicalEventPath(pathname, event) {
  return typeof pathname === 'string' && pathname === eventPath(event);
}
