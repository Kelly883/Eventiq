export declare function formatDate(value: unknown, options?: Intl.DateTimeFormatOptions): string;
export declare function calculateAvailabilityStatus(
  totalAvailable: number,
  totalSold?: number,
  lowStockThreshold?: number,
): 'unavailable' | 'sold_out' | 'low_stock' | 'available';
export declare function groupEventsByDate<T extends { start_datetime: string }>(
  events?: readonly T[],
): Record<string, T[]>;
export declare function debounceSearch<A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs?: number,
): ((...args: A) => void) & { cancel: () => void };
