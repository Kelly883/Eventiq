import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

/**
 * PRD step 217 — client-side discovery UI state (Zustand).
 * Filters/search/wishlist persist across navigation (localStorage:
 * preserved on back-navigation within the tab, not forever). The browse
 * URL remains the shareable source of truth; EventBrowsePage mirrors
 * its URL filters into this store on every change and reads the
 * wishlist slice for favorite hearts, so the store is the live
 * cross-page copy rather than a dead duplicate.
 */
const initialFilters = {
  searchQuery: '',
  searchShowing: false,
  selectedCategory: null,
  categoryId: null, // legacy alias of selectedCategory
  dateRange: '',
  startDate: '',
  endDate: '',
  priceMin: null,
  priceMax: null,
  locationSearch: '',
  sortBy: 'date_asc',
  sortOrder: 'asc',
};

export const useEventStore = create(persist((set, get) => ({
  ...initialFilters,
  wishlistIds: [],

  setSearchQuery: (searchQuery) => set({ searchQuery, searchShowing: Boolean(searchQuery) }),
  setSearchShowing: (searchShowing) => set({ searchShowing }),
  setSelectedCategory: (selectedCategory) => set({ selectedCategory, categoryId: selectedCategory }),
  setCategoryId: (categoryId) => set({ categoryId, selectedCategory: categoryId }),
  setDateRange: (dateRange, startDate = '', endDate = '') => set({ dateRange, startDate, endDate }),
  setPriceRange: (priceMin, priceMax) => set({ priceMin, priceMax }),
  setLocationSearch: (locationSearch) => set({ locationSearch }),
  setSortBy: (sortBy) => set({ sortBy, sortOrder: String(sortBy).endsWith('_desc') ? 'desc' : 'asc' }),
  setSortOrder: (sortOrder) => set({ sortOrder }),
  /** Mirror a full filter set (browse URL -> store). */
  syncFilters: (patch) => set((state) => {
    const next = { ...state, ...patch };
    if ('selectedCategory' in patch) next.categoryId = patch.selectedCategory;
    if ('searchQuery' in patch) next.searchShowing = Boolean(patch.searchQuery);
    return next;
  }),
  clearAllFilters: () => set({ ...initialFilters }),
  resetFilters: () => set({ ...initialFilters }),

  setWishlistIds: (ids) => set({ wishlistIds: [...new Set((ids ?? []).map(Number))] }),
  addToWishlist: (id) => set((s) => ({ wishlistIds: [...new Set([...s.wishlistIds, Number(id)])] })),
  removeFromWishlist: (id) => set((s) => ({ wishlistIds: s.wishlistIds.filter((x) => x !== Number(id)) })),
  toggleWishlist: (id) => {
    const has = get().wishlistIds.includes(Number(id));
    if (has) get().removeFromWishlist(id); else get().addToWishlist(id);
    return !has;
  },
  clearWishlist: () => set({ wishlistIds: [] }),
  // Session end (logout/expiry/cross-tab): the wishlist belongs to the
  // signed-in user and the persisted copy must not rehydrate for the
  // next user. Resetting through set() also rewrites the persisted
  // state to the empty defaults instead of leaving the old copy.
  resetStore: () => set({ ...initialFilters, wishlistIds: [] }),
}), {
  name: 'event-discovery-filters',
  storage: createJSONStorage(() => localStorage),
}));
