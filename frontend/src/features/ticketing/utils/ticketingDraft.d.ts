export function ticketingDraftKey(eventId: string | number): string;
export function saveTicketingDraft(
  storage: Storage,
  eventId: string | number,
  userId: string | number | null | undefined,
  tiers: unknown[],
): boolean;
export function consumeTicketingDraft(
  storage: Storage,
  eventId: string | number,
  userId: string | number | null | undefined,
): unknown[] | null;
export function clearTicketingDraft(storage: Storage, eventId: string | number): void;
