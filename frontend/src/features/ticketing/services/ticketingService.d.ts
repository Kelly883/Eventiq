/** Tier row as edited by TicketTierManagementPage (round-trips to the API). */
export interface EditableTicketTier {
  id?: number | string | null;
  name: string;
  description?: string | null;
  price: number | string;
  quantity?: number | string | null;
  sales_start_date?: string | null;
  sales_end_date?: string | null;
  is_active?: boolean;
  status?: string;
  currency?: string;
  max_per_customer?: number | string | null;
  min_purchase?: number | string | null;
  max_purchase?: number | string | null;
  early_bird_price?: number | string | null;
  early_bird_end_date?: string | null;
  tier_image_url?: string | null;
  [key: string]: unknown;
}

export declare const ticketingService: {
  getTicketTiers: (
    eventId: number | string,
  ) => Promise<{ event: unknown; tiers: EditableTicketTier[] }>;
  updateTicketTiers: (
    eventId: number | string,
    tiers: EditableTicketTier[],
    options?: { confirmDeleteSoldTiers?: boolean },
  ) => Promise<unknown>;
};
