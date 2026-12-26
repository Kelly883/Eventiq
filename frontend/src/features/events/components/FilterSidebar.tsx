import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import type { DiscoveryCategory, PriceRange } from '../types/shared';
import { getCategoryIcon } from '../utils/categoryIcons';
import PriceRangeSlider from './PriceRangeSlider';

export interface FilterSidebarFilters {
  /** Single category slug — the API's byCategory is an exact match. */
  category?: string;
  /** upcoming | week | month | custom (backend date_range vocabulary). */
  dateRange?: string;
  startDate?: string;
  endDate?: string;
  minPrice?: number;
  maxPrice?: number;
  location?: string;
}

export type CategoriesState = 'loading' | 'error' | 'ready';

export interface FilterSidebarProps {
  currentFilters: FilterSidebarFilters;
  onChange: (next: FilterSidebarFilters) => void;
  availableCategories?: DiscoveryCategory[];
  /**
   * Fetch state for availableCategories. 'unavailable' wording is
   * reserved for a failed fetch; a successful empty response is
   * "No categories yet", and loading is its own state. Defaults to
   * 'ready' when the parent supplies categories without a state.
   */
  categoriesState?: CategoriesState;
  priceRange?: PriceRange;
  showDateRange?: boolean;
}

const DATE_OPTIONS = [
  { label: 'Upcoming', value: 'upcoming' },
  { label: 'This Week', value: 'week' },
  { label: 'This Month', value: 'month' },
  { label: 'Custom Range', value: 'custom' },
];

/**
 * Discovery filters. Desktop: sticky sidebar. Mobile (<768px): a
 * "Filters" button opening a drawer (Escape / backdrop / close button).
 * Every control emits the full next filter object via onChange;
 * location is debounced so typing does not refetch per keystroke.
 */
export const FilterSidebar = ({
  currentFilters,
  onChange,
  availableCategories,
  categoriesState,
  priceRange,
  showDateRange = true,
}: FilterSidebarProps) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [fetchedCategories, setFetchedCategories] = useState<DiscoveryCategory[]>([]);
  const [fetchedState, setFetchedState] = useState<CategoriesState>('loading');
  const [locationDraft, setLocationDraft] = useState(currentFilters.location || '');
  const locationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filtersRef = useRef(currentFilters);
  filtersRef.current = currentFilters;

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Only self-fetch when the parent did not supply categories.
  useEffect(() => {
    if (availableCategories !== undefined) return undefined;
    let active = true;
    api
      .get('/events/public/filters')
      .then((res) => {
        if (!active) return;
        const cats = res.data?.data?.categories ?? [];
        setFetchedCategories(
          (Array.isArray(cats) ? cats : []).map((c: DiscoveryCategory | string) =>
            typeof c === 'string' ? { id: c, slug: c, name: c } : c,
          ),
        );
        setFetchedState('ready');
      })
      .catch(() => {
        if (active) {
          setFetchedCategories([]);
          setFetchedState('error');
        }
      });
    return () => {
      active = false;
    };
  }, [availableCategories]);

  useEffect(() => {
    setLocationDraft(currentFilters.location || '');
  }, [currentFilters.location]);

  useEffect(
    () => () => {
      if (locationTimer.current) clearTimeout(locationTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const categories = availableCategories ?? fetchedCategories;
  const resolvedCategoriesState: CategoriesState =
    categoriesState ?? (availableCategories !== undefined ? 'ready' : fetchedState);
  const minDefault = priceRange?.min ?? 0;
  const maxDefault = priceRange?.max ?? 100000;
  const minPrice = currentFilters.minPrice ?? minDefault;
  const maxPrice = currentFilters.maxPrice ?? maxDefault;

  const emit = (patch: Partial<FilterSidebarFilters>) =>
    onChange({ ...filtersRef.current, ...patch });

  const handleLocation = (value: string) => {
    setLocationDraft(value);
    if (locationTimer.current) clearTimeout(locationTimer.current);
    locationTimer.current = setTimeout(
      () => emit({ location: value.trim() || undefined }),
      400,
    );
  };

  const chipClass = (selected: boolean) =>
    `inline-flex min-h-[44px] max-w-full items-center gap-1.5 break-words rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
      selected
        ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
        : 'border-slate-200 text-slate-600 hover:border-slate-400'
    }`;

  const body = (
    <div className="space-y-5">
      <section aria-labelledby="filter-category-heading">
        <h4 id="filter-category-heading" className="mb-2 text-sm font-semibold text-slate-800">
          Category
        </h4>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by category">
          <button
            type="button"
            aria-pressed={!currentFilters.category}
            onClick={() => emit({ category: undefined })}
            className={chipClass(!currentFilters.category)}
          >
            All Events
          </button>
          {categories.map((cat) => {
            const value = String(cat.slug ?? cat.id ?? cat.name);
            const selected = currentFilters.category === value;
            const Icon = getCategoryIcon(value);
            return (
              <button
                key={cat.id ?? value}
                type="button"
                aria-pressed={selected}
                onClick={() => emit({ category: selected ? undefined : value })}
                className={chipClass(selected)}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden={true} />
                {cat.name}
                {cat.events_count != null ? ` (${cat.events_count})` : ''}
              </button>
            );
          })}
        </div>
        {categories.length === 0 && (
          <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500" aria-live="polite">
            {resolvedCategoriesState === 'loading'
              ? 'Loading categories…'
              : resolvedCategoriesState === 'error'
                ? `Categories unavailable right now — search, ${showDateRange ? 'date, ' : ''}price and location filters still work.`
                : `No categories yet — search, ${showDateRange ? 'date, ' : ''}price and location filters still work.`}
          </p>
        )}
      </section>

      {showDateRange && (
      <section aria-labelledby="filter-date-heading">
        <h4 id="filter-date-heading" className="mb-2 text-sm font-semibold text-slate-800">
          Date Range
        </h4>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Date range filters">
          {DATE_OPTIONS.map((opt) => {
            const selected = currentFilters.dateRange === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={selected}
                onClick={() =>
                  emit({
                    dateRange: selected ? undefined : opt.value,
                    ...(opt.value !== 'custom'
                      ? { startDate: undefined, endDate: undefined }
                      : {}),
                  })
                }
                className={chipClass(selected)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {currentFilters.dateRange === 'custom' && (
          <div className="mt-3 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
            <div>
              <label htmlFor="filter-start-date" className="mb-1 block text-xs text-slate-600">
                Start date
              </label>
              <input
                id="filter-start-date"
                type="date"
                value={currentFilters.startDate || ''}
                max={currentFilters.endDate || undefined}
                onChange={(e) => emit({ startDate: e.target.value || undefined })}
                className="min-h-[44px] w-full min-w-0 rounded-xl border border-slate-300 px-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="filter-end-date" className="mb-1 block text-xs text-slate-600">
                End date
              </label>
              <input
                id="filter-end-date"
                type="date"
                value={currentFilters.endDate || ''}
                min={currentFilters.startDate || undefined}
                onChange={(e) => emit({ endDate: e.target.value || undefined })}
                className="min-h-[44px] w-full min-w-0 rounded-xl border border-slate-300 px-2 text-sm"
              />
            </div>
          </div>
        )}
      </section>
      )}

      <section aria-labelledby="filter-price-heading">
        <h4 id="filter-price-heading" className="mb-2 text-sm font-semibold text-slate-800">
          Price
        </h4>
        <div className="min-w-0 overflow-hidden px-1">
        <PriceRangeSlider
          min={minDefault}
          max={maxDefault}
          value={[minPrice, maxPrice]}
          onChange={([lo, hi]) => emit({ minPrice: lo, maxPrice: hi })}
          step={500}
          currency="NGN"
        />
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="filter-min-price" className="mb-1 block text-xs text-slate-600">
              Min price
            </label>
            <input
              id="filter-min-price"
              type="number"
              min={minDefault}
              max={maxPrice}
              value={minPrice}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) emit({ minPrice: Math.max(minDefault, Math.min(v, maxPrice)) });
              }}
              className="min-h-[44px] w-full min-w-0 rounded-xl border border-slate-300 px-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="filter-max-price" className="mb-1 block text-xs text-slate-600">
              Max price
            </label>
            <input
              id="filter-max-price"
              type="number"
              min={minPrice}
              max={maxDefault}
              value={maxPrice}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) emit({ maxPrice: Math.min(maxDefault, Math.max(v, minPrice)) });
              }}
              className="min-h-[44px] w-full min-w-0 rounded-xl border border-slate-300 px-2 text-sm"
            />
          </div>
        </div>
      </section>

      <section>
        <label htmlFor="filter-location" className="mb-2 block text-sm font-semibold text-slate-800">
          Location
        </label>
        <input
          id="filter-location"
          type="search"
          value={locationDraft}
          onChange={(e) => handleLocation(e.target.value)}
          placeholder="Venue or city"
          className="min-h-[44px] w-full min-w-0 rounded-xl border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </section>

      <button
        type="button"
        onClick={() =>
          onChange({ minPrice: minDefault, maxPrice: maxDefault })
        }
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 px-4 text-sm font-semibold text-indigo-700 hover:bg-indigo-100"
      >
        Clear Filters
      </button>
    </div>
  );

  const activeCount = [currentFilters.category, currentFilters.dateRange, currentFilters.location,
    currentFilters.minPrice != null && currentFilters.minPrice > minDefault ? 'min' : null,
    currentFilters.maxPrice != null && currentFilters.maxPrice < maxDefault ? 'max' : null,
  ].filter(Boolean).length;
  if (isMobile) {
    return (
      <>
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
          aria-haspopup="dialog"
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 shadow-sm"
        >
          Filters{activeCount > 0 ? ` (${activeCount} active)` : ''}
        </button>
        {drawerOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/40"
            onClick={(e) => {
              if (e.target === e.currentTarget) setDrawerOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filters"
              className="absolute inset-y-0 left-0 w-80 max-w-[85vw] overflow-y-auto bg-white p-4 shadow-xl sm:p-5"
            >
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-base font-bold text-slate-900">Filters</h3>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close filters"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-300 text-sm"
                >
                  ✕
                </button>
              </div>
              {body}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <aside aria-label="Event filters" className="sticky top-6 min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <h3 className="mb-4 text-base font-bold text-slate-900">Filters</h3>
      {body}
    </aside>
  );
};

export default FilterSidebar;
