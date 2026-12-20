export interface FormattedEvent {
  id: number | string | null;
  title: string;
  category: { name: string; slug: string } | null;
  image: string | null;
  start: string | null;
  end: string | null;
  venue: string | null;
  venueAddress: string | null;
  ticketTiers: unknown[];
}

export declare function formatEvent(event: unknown): FormattedEvent | null;
