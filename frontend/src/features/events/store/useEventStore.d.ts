export interface EventStoreState {
  searchQuery: string;
  searchShowing: boolean;
  selectedCategory: unknown;
  categoryId: unknown;
  dateRange: string;
  startDate: string;
  endDate: string;
  priceMin: number | null;
  priceMax: number | null;
  locationSearch: string;
  sortBy: string;
  sortOrder: string;
  wishlistIds: number[];
  setSearchQuery: (searchQuery: string) => void;
  setSearchShowing: (searchShowing: boolean) => void;
  setSelectedCategory: (selectedCategory: unknown) => void;
  setCategoryId: (categoryId: unknown) => void;
  setDateRange: (dateRange: string, startDate?: string, endDate?: string) => void;
  setPriceRange: (priceMin: number | null, priceMax: number | null) => void;
  setLocationSearch: (locationSearch: string) => void;
  setSortBy: (sortBy: string) => void;
  setSortOrder: (sortOrder: string) => void;
  syncFilters: (patch: Partial<EventStoreState>) => void;
  clearAllFilters: () => void;
  resetFilters: () => void;
  setWishlistIds: (ids: unknown[]) => void;
  addToWishlist: (id: unknown) => void;
  removeFromWishlist: (id: unknown) => void;
  toggleWishlist: (id: unknown) => boolean;
  clearWishlist: () => void;
  resetStore: () => void;
}

export declare const useEventStore: {
  <T>(selector: (state: EventStoreState) => T): T;
  (): EventStoreState;
  getState: () => EventStoreState;
  setState: (partial: Partial<EventStoreState>) => void;
};
