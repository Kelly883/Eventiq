/**
 * Helpers for the public events API contract:
 *   GET /api/events          published, upcoming by default;
 *                            search/category/sort/page/per_page + meta
 *   GET /api/events/{id}     detail incl. organizer{id,name,avatar} and
 *                            ticket_tiers[] { effective_price, currency,
 *                            remaining, sold_out, min_purchase,
 *                            max_purchase, max_per_customer }
 *   GET /api/events/{id}/related
 *
 * Money is always formatted with the currency the API sent. When the API
 * sends no currency we render the bare amount rather than inventing one
 * (the old detail page hardcoded "$", the calendar hardcoded "₦").
 */

export const SORT_OPTIONS = [
  { value: 'date_asc', label: 'Date: soonest first' },
  { value: 'date_desc', label: 'Date: latest first' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
];

export const DEFAULT_SORT = 'date_asc';

export function isValidSort(value) {
  return SORT_OPTIONS.some((option) => option.value === value);
}

const CURRENCY_SYMBOLS = {
  NGN: '₦',
  USD: '$',
  EUR: '€',
  GBP: '£',
  GHS: '₵',
  KES: 'KSh',
  ZAR: 'R',
};

/** Format an amount with the API-provided currency (never a hardcoded one). */
export function formatMoney(amount, currency) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 'Price TBA';
  // Whole amounts read cleaner without trailing kobo/cents
  // (₦10,000 not ₦10,000.00); fractional amounts keep 2dp.
  const whole = Number.isInteger(value);
  const formatted = value.toLocaleString(undefined, {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  if (!currency) return formatted;
  const code = String(currency).toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code];
  return symbol ? `${symbol}${formatted}` : `${code} ${formatted}`;
}

/** Effective (pricing-window / early-bird aware) unit price of a tier. */
export function tierUnitPrice(tier) {
  const price = Number(tier?.effective_price ?? tier?.price);
  return Number.isFinite(price) ? price : null;
}

/**
 * Tickets left for a tier, or null when the API does not say (unlimited /
 * unknown — never render that as sold out).
 */
export function tierRemaining(tier) {
  if (!tier) return null;
  if (tier.remaining != null) return Number(tier.remaining);
  if (tier.available_count != null) return Number(tier.available_count);
  if (tier.quantity != null) {
    return Math.max(0, Number(tier.quantity) - Number(tier.sold_count ?? 0));
  }
  return null;
}

export function tierSoldOut(tier) {
  if (!tier) return true;
  if (tier.sold_out === true || tier.is_sold_out === true) return true;
  if (tier.is_available === false) return true;
  const remaining = tierRemaining(tier);
  return remaining != null && remaining <= 0;
}

/**
 * Quantity bounds for one add-to-cart action, honouring every limit the
 * API sends: min_purchase, max_purchase, max_per_customer (minus what is
 * already in the cart for this tier) and remaining stock.
 * `max < min` means the tier cannot be bought right now (e.g. fewer left
 * than the minimum purchase, or the per-customer cap is already reached).
 */
export function tierQuantityBounds(tier, alreadyInCart = 0) {
  const min = Math.max(1, Number(tier?.min_purchase) || 1);
  let max = Infinity;
  if (tier?.max_purchase != null) max = Math.min(max, Number(tier.max_purchase));
  if (tier?.max_per_customer != null) {
    max = Math.min(max, Number(tier.max_per_customer) - alreadyInCart);
  }
  const remaining = tierRemaining(tier);
  if (remaining != null) max = Math.min(max, remaining);
  return { min, max };
}

export function clampQuantity(quantity, bounds) {
  const value = Math.floor(Number(quantity));
  if (!Number.isFinite(value)) return bounds.min;
  return Math.min(Math.max(value, bounds.min), Math.max(bounds.max, bounds.min));
}

/** Category may arrive as a slug string or an object { id, name, slug }. */
export function eventCategory(event) {
  const category = event?.category;
  if (!category) return null;
  if (typeof category === 'string') {
    return { name: category, slug: category.toLowerCase().replace(/\s+/g, '-') };
  }
  const name = category.name ?? category.slug ?? null;
  if (!name) return null;
  return {
    name,
    slug: category.slug ?? String(name).toLowerCase().replace(/\s+/g, '-'),
  };
}

export function eventTitle(event) {
  return event?.title || event?.name || 'Event';
}

export function eventImage(event) {
  return event?.image_url || event?.banner_image_url || event?.image || null;
}

export function eventStart(event) {
  return event?.start_datetime || event?.start_date || null;
}

export function eventEnd(event) {
  return event?.end_datetime || event?.end_date || null;
}

export function eventVenue(event) {
  if (!event) return null;
  if (typeof event.venue === 'string' && event.venue) return event.venue;
  if (event.venue && typeof event.venue === 'object') {
    return event.venue.name || event.venue.address || null;
  }
  return event.venue_name || event.location || null;
}

export function eventVenueAddress(event) {
  if (event?.venue && typeof event.venue === 'object') {
    return event.venue.address || null;
  }
  return event?.venue_address || null;
}

/**
 * Build the cart line the existing cart/checkout flow consumes.
 * CartContext/CartPage read ticketTierId/unitPrice/eventTitle/tierName;
 * POST /cart/verify and POST /checkout/create-payment-intent validate
 * items.*.ticket_tier_id + items.*.quantity, and CheckoutPage derives
 * event_id from cart[0].event_id — so the line carries both spellings.
 */
export function buildCartItem(event, tier, quantity) {
  const title = eventTitle(event);
  const tierName = tier?.name || 'General Admission';
  return {
    id: `event-${event.id}-tier-${tier.id}`,
    event_id: event.id,
    eventId: event.id,
    ticket_tier_id: tier.id,
    ticketTierId: tier.id,
    quantity,
    unitPrice: tierUnitPrice(tier) ?? 0,
    currency: tier?.currency ?? event?.currency ?? null,
    eventTitle: title,
    title,
    name: title,
    tierName,
    eventDate: eventStart(event) || '',
    eventTimezone: event?.timezone ?? null,
    eventVenue: eventVenue(event) || '',
  };
}

/** Quantity of one tier already in the cart (for max_per_customer). */
export function cartQuantityForTier(cart, eventId, tierId) {
  if (!Array.isArray(cart)) return 0;
  return cart
    .filter(
      (item) =>
        Number(item.ticket_tier_id ?? item.ticketTierId) === Number(tierId) &&
        (item.event_id == null || Number(item.event_id) === Number(eventId)),
    )
    .reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
}

/** Rows from a list payload: { data: [...] } or paginator { data: { data: [...] } }. */
export function extractRows(payload) {
  const data = payload?.data;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(payload)) return payload;
  return [];
}

/**
 * Pagination meta from { meta: { current_page, last_page, total, per_page } }
 * (also tolerates the paginator fields living on data itself). Falls back
 * to a single page holding the rows we got.
 */
export function parsePaginationMeta(payload, rowCount = 0) {
  const meta =
    payload?.meta ||
    payload?.data?.meta ||
    (payload?.data && !Array.isArray(payload.data) ? payload.data : null) ||
    {};
  const num = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  const total = num(meta.total, rowCount);
  const perPage = num(meta.per_page, rowCount || 1);
  return {
    currentPage: num(meta.current_page, 1),
    lastPage: Math.max(1, num(meta.last_page, Math.ceil(total / perPage) || 1)),
    total,
    perPage,
  };
}

/** Related rows: never the event itself, never the same id twice. */
export function dedupeRelated(rows, eventId) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (!row || row.id == null) return false;
    if (Number(row.id) === Number(eventId)) return false;
    const key = String(row.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Unit a tier is sold in. A "Table for 5" tier is priced per table
 * (seating 5), so quantity means tables — saying "tickets" there
 * makes buyers think ₦100,000 is per person or quantity is seats.
 */
export function tierUnit(tier) {
  const name = String(tier?.name || '');
  const seats = name.match(/table\s+for\s+(\d+)/i) || name.match(/table\s+of\s+(\d+)/i);
  if (/table/i.test(name)) {
    return {
      singular: 'table',
      plural: 'tables',
      seatsPerUnit: seats ? Number(seats[1]) : null,
    };
  }
  return { singular: 'ticket', plural: 'tickets', seatsPerUnit: null };
}

/** Why the quantity cap is what it is, for clamp messaging. */
export function tierLimitReason(tier, bounds, alreadyInCart = 0) {
  if (!bounds || !Number.isFinite(bounds.max)) return null;
  if (tier?.max_per_customer != null &&
      Number(tier.max_per_customer) - alreadyInCart <= bounds.max) {
    return { kind: 'per-customer', limit: Number(tier.max_per_customer) };
  }
  if (tier?.max_purchase != null && Number(tier.max_purchase) <= bounds.max) {
    return { kind: 'per-order', limit: Number(tier.max_purchase) };
  }
  const remaining = tierRemaining(tier);
  if (remaining != null && remaining <= bounds.max) {
    return { kind: 'remaining', limit: remaining };
  }
  return { kind: 'per-order', limit: bounds.max };
}
