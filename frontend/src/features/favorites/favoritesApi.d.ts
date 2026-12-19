export declare function fetchFavoriteIds(): Promise<Set<number>>;
export declare function fetchFavorites(opts?: { page?: number; perPage?: number }): Promise<{
  items: Array<Record<string, unknown>>;
  currentPage: number;
  lastPage: number;
  total: number;
}>;
export declare function favoriteEventOf(row: unknown): Record<string, unknown> | null;
export declare function favoriteEventIdOf(row: unknown): string | number | undefined;
