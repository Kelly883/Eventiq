import { useEffect } from 'react';
import { eventPath } from './eventUrl.js';
import {
  eventCategory,
  eventEnd,
  eventImage,
  eventStart,
  eventTitle,
  eventVenue,
  eventVenueAddress,
  tierSoldOut,
  tierUnitPrice,
} from './publicEvent.js';

/**
 * Client-side JSON-LD (schema.org) for the public surfaces.
 *
 * Visibility: builders only describe what the public API already
 * returned. The detail/browse endpoints are publiclyVisible-gated
 * server-side (published + is_public, public tiers only); the guards
 * below re-apply that rule client-side so a private/draft row or a
 * private organizer can never be described even if a payload shape
 * changes. Availability comes from each tier's sold-out state at load
 * time; no remaining-inventory count is ever claimed (it would go
 * stale immediately), and offers are omitted entirely when there are
 * no public tiers or no currency to price them in.
 */

const NON_PUBLIC_STATUSES = new Set(['draft', 'pending_review', 'flagged', 'private']);

export function isPublicEventForSeo(event) {
  if (!event || event.id == null) return false;
  if (event.is_public === false || event.isPublic === false) return false;
  if (NON_PUBLIC_STATUSES.has(String(event.status || '').toLowerCase())) return false;
  return true;
}

function normalizeOrigin(origin) {
  const text = typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';
  return /^https?:\/\/[^/]+/i.test(text) ? text : '';
}

function absoluteUrl(origin, path) {
  const base = normalizeOrigin(origin);
  return base ? `${base}${path}` : path;
}

function absoluteImage(origin, image) {
  if (!image || typeof image !== 'string') return null;
  try {
    const url = new URL(image, normalizeOrigin(origin) || 'https://invalid.local');
    if (!/^https?:$/.test(url.protocol)) return null;
    if (url.hostname === 'invalid.local') return null;
    return url.href;
  } catch {
    return null;
  }
}

function plainText(value, maxLength = 1000) {
  if (!value) return null;
  const text = String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
  return text || null;
}

function validDateString(value) {
  if (!value) return null;
  const text = String(value);
  return Number.isNaN(new Date(text).getTime()) ? null : text;
}

function offerAvailability(tier, now) {
  const salesStart = validDateString(tier?.sales_start_date || tier?.salesStartDate);
  if (salesStart && new Date(salesStart).getTime() > now.getTime()) {
    return 'https://schema.org/PreOrder';
  }
  return tierSoldOut(tier)
    ? 'https://schema.org/SoldOut'
    : 'https://schema.org/InStock';
}

function eventOffers(event, url, now) {
  const tiers = Array.isArray(event?.ticket_tiers) ? event.ticket_tiers : [];
  const offers = tiers
    .filter((tier) => tier
      && tier.is_visible !== false
      && tier.is_active !== false
      && !NON_PUBLIC_STATUSES.has(String(tier.status || '').toLowerCase()))
    .map((tier) => {
      const price = tierUnitPrice(tier);
      const currency = tier.currency ?? event.currency ?? null;
      if (price == null || !currency) return null;
      const offer = {
        '@type': 'Offer',
        name: plainText(tier.name, 120) || undefined,
        price,
        priceCurrency: String(currency).toUpperCase(),
        availability: offerAvailability(tier, now),
        url,
      };
      const validFrom = validDateString(tier.sales_start_date || tier.salesStartDate);
      if (validFrom) offer.validFrom = validFrom;
      return offer;
    })
    .filter(Boolean);
  return offers.length ? offers : null;
}

/** schema.org/Event for one publicly visible event, or null. */
export function buildEventJsonLd(event, origin, now = new Date()) {
  if (!isPublicEventForSeo(event)) return null;
  const url = absoluteUrl(origin, eventPath(event));
  const startDate = validDateString(eventStart(event));
  const endDate = validDateString(eventEnd(event));
  const cancelled = String(event.status || '').toLowerCase() === 'cancelled';
  const ended = endDate != null && new Date(endDate).getTime() < now.getTime();
  const venue = plainText(eventVenue(event), 200);
  const venueAddress = plainText(eventVenueAddress(event), 300);
  const image = absoluteImage(origin, eventImage(event));
  const description = plainText(event.description);

  const data = {
    '@type': 'Event',
    name: eventTitle(event),
    url,
    ...(description ? { description } : {}),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
    eventStatus: cancelled
      ? 'https://schema.org/EventCancelled'
      : 'https://schema.org/EventScheduled',
    ...(venue ? { eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode' } : {}),
    ...(image ? { image: [image] } : {}),
  };

  if (venue || venueAddress) {
    const location = { '@type': 'Place', name: venue || venueAddress };
    if (venueAddress && venueAddress !== venue) {
      location.address = { '@type': 'PostalAddress', streetAddress: venueAddress };
    }
    const latitude = Number(event.latitude);
    const longitude = Number(event.longitude);
    if (event.latitude != null && event.longitude != null
      && Number.isFinite(latitude) && Number.isFinite(longitude)) {
      location.geo = { '@type': 'GeoCoordinates', latitude, longitude };
    }
    data.location = location;
  }

  // Private organizers are minimized to nulls by the API; re-check here
  // so a name can never leak into structured data.
  const organizer = event.organizer && typeof event.organizer === 'object'
    ? event.organizer
    : null;
  const organizerName = organizer
    && organizer.is_public !== false
    && organizer.isPublic !== false
    ? plainText(organizer.name || organizer.displayName, 200)
    : null;
  if (organizerName) {
    data.organizer = {
      '@type': 'Organization',
      name: organizerName,
      ...(organizer.id != null
        ? { url: absoluteUrl(origin, `/o/${encodeURIComponent(String(organizer.id))}`) }
        : {}),
    };
  }

  if (!cancelled && !ended) {
    const offers = eventOffers(event, url, now);
    if (offers) data.offers = offers;
  }
  return data;
}

/** schema.org/BreadcrumbList: Home > Events > [Category >] Event. */
export function buildEventBreadcrumbJsonLd(event, origin) {
  if (!isPublicEventForSeo(event)) return null;
  const items = [
    { name: 'Home', item: absoluteUrl(origin, '/') },
    { name: 'Events', item: absoluteUrl(origin, '/events') },
  ];
  const category = eventCategory(event);
  if (category?.slug && category?.name) {
    items.push({
      name: category.name,
      item: absoluteUrl(origin, `/events?category=${encodeURIComponent(category.slug)}`),
    });
  }
  items.push({ name: eventTitle(event), item: absoluteUrl(origin, eventPath(event)) });
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((entry, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: entry.name,
      item: entry.item,
    })),
  };
}

/** Detail-page @graph: Event + BreadcrumbList (null when not public). */
export function buildEventDetailJsonLd(event, origin, now = new Date()) {
  const eventData = buildEventJsonLd(event, origin, now);
  if (!eventData) return null;
  return {
    '@context': 'https://schema.org',
    '@graph': [eventData, buildEventBreadcrumbJsonLd(event, origin)],
  };
}

/** Home-page @graph: Organization + WebSite with SearchAction. */
export function buildHomeJsonLd(origin) {
  const base = normalizeOrigin(origin);
  const home = base ? `${base}/` : '/';
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: 'EventIQ',
        url: home,
        ...(base ? { logo: `${base}/favicon.svg` } : {}),
      },
      {
        '@type': 'WebSite',
        name: 'EventIQ',
        url: home,
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: `${absoluteUrl(origin, '/events')}?q={search_term_string}`,
          },
          'query-input': 'required name=search_term_string',
        },
      },
    ],
  };
}

/**
 * Browse-page ItemList over the events actually loaded (public browse
 * results only). numberOfItems counts listed items, never the API
 * total, so it cannot claim inventory that is not on the page.
 */
export function buildBrowseItemListJsonLd(events, origin, name = 'Events on EventIQ') {
  const seen = new Set();
  const items = (Array.isArray(events) ? events : [])
    .filter((event) => {
      if (!isPublicEventForSeo(event) || seen.has(String(event.id))) return false;
      seen.add(String(event.id));
      return true;
    })
    .map((event, index) => {
      const startDate = validDateString(eventStart(event));
      return {
        '@type': 'ListItem',
        position: index + 1,
        item: {
          '@type': 'Event',
          name: eventTitle(event),
          url: absoluteUrl(origin, eventPath(event)),
          ...(startDate ? { startDate } : {}),
        },
      };
    });
  if (!items.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    numberOfItems: items.length,
    itemListElement: items,
  };
}

/**
 * Serialize JSON-LD for safe embedding in a <script> element: escaping
 * <, > and & (plus JS line separators) means a title/description
 * containing "</script>" can never break out of the script block.
 * The result is still valid JSON and parses back to the same values.
 */
export function serializeJsonLd(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Inject/replace one JSON-LD script in <head> for the lifetime of the
 * calling component. `data` null/undefined renders nothing (and any
 * previous script for this id is removed by effect cleanup).
 */
export function useJsonLd(id, data) {
  const serialized = data ? serializeJsonLd(data) : null;
  useEffect(() => {
    if (!serialized || typeof document === 'undefined') return undefined;
    const selector = `script[type="application/ld+json"][data-eventiq-jsonld="${id}"]`;
    let script = document.head.querySelector(selector);
    if (!script) {
      script = document.createElement('script');
      script.type = 'application/ld+json';
      script.setAttribute('data-eventiq-jsonld', id);
      document.head.appendChild(script);
    }
    script.textContent = serialized;
    return () => {
      script.remove();
    };
  }, [id, serialized]);
}
