import {
  eventCategory,
  eventEnd,
  eventImage,
  eventStart,
  eventTitle,
  eventVenue,
  eventVenueAddress,
  extractRows,
} from './publicEvent.js';

/**
 * Normalize a raw event payload (public resource or organizer model shape)
 * into the flat display shape cards/lists render. Null-safe: unknown
 * fields come back as null, never invented.
 */
export const formatEvent = (event) => {
  if (!event || typeof event !== 'object') return null;
  return {
    id: event.id ?? null,
    title: eventTitle(event),
    category: eventCategory(event),
    image: eventImage(event),
    start: eventStart(event),
    end: eventEnd(event),
    venue: eventVenue(event),
    venueAddress: eventVenueAddress(event),
    ticketTiers: extractRows(event.ticket_tiers ?? event.ticketTiers ?? []),
  };
};
