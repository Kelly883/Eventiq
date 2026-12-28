export interface SortOption {
  value: string;
  label: string;
}
export declare const SORT_OPTIONS: SortOption[];
export declare const DEFAULT_SORT: string;
export declare function isValidSort(value: unknown): boolean;
export declare function formatMoney(
  amount: number | string | null | undefined,
  currency?: string | null,
): string;
export declare function tierUnitPrice(tier: Record<string, unknown> | null | undefined): number | null;
export declare function tierRemaining(tier: Record<string, unknown> | null | undefined): number | null;
export declare function tierSoldOut(tier: Record<string, unknown> | null | undefined): boolean;
export declare function tierQuantityBounds(
  tier: Record<string, unknown> | null | undefined,
  alreadyInCart?: number,
): { min: number; max: number };
export declare function clampQuantity(
  quantity: number,
  bounds: { min: number; max: number },
): number;
export declare function eventCategory(
  event: Record<string, unknown> | null | undefined,
): { name: string; slug: string } | null;
export declare function eventTitle(event: Record<string, unknown> | null | undefined): string;
export declare function eventImage(event: Record<string, unknown> | null | undefined): string | null;
export declare function eventStart(event: Record<string, unknown> | null | undefined): string | null;
export declare function eventEnd(event: Record<string, unknown> | null | undefined): string | null;
export declare function eventVenue(event: Record<string, unknown> | null | undefined): string | null;
export declare function eventVenueAddress(
  event: Record<string, unknown> | null | undefined,
): string | null;
export declare function buildCartItem(
  event: Record<string, unknown>,
  tier: Record<string, unknown>,
  quantity: number,
): Record<string, unknown>;
export declare function cartQuantityForTier(
  cart: unknown,
  eventId: number | string,
  tierId: number | string,
): number;
export declare function extractRows(payload: unknown): unknown[];
export declare function parsePaginationMeta(
  payload: unknown,
  rowCount?: number,
): { currentPage: number; lastPage: number; total: number; perPage: number };
export declare function dedupeRelated<T extends { id?: unknown }>(
  rows: T[] | unknown,
  eventId: number | string,
): T[];
export declare function tierUnit(tier: Record<string, unknown> | null | undefined): {
  singular: string;
  plural: string;
  seatsPerUnit: number | null;
};
export declare function tierLimitReason(
  tier: Record<string, unknown> | null | undefined,
  bounds: { min: number; max: number },
  alreadyInCart?: number,
): { kind: 'per-customer' | 'per-order' | 'remaining'; limit: number } | null;
