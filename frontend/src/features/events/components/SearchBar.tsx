import React, { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useEventSearch } from '../hooks/useDiscovery.js';
import type { SearchSuggestion } from '../types/shared';
import { eventPath } from '../utils/eventUrl';

export interface SearchBarProps {
  /** Called with the chosen suggestion (navigation also happens). */
  onSearch?: (suggestion: SearchSuggestion) => void;
  /** Controlled query (e.g. URL ?q= on the browse page). */
  value?: string;
  onQueryChange?: (query: string) => void;
  placeholder?: string;
  label?: string;
  id?: string;
  locale?: string;
}

/**
 * Autocomplete over GET /events/public/search (debounced, stale-response
 * guarded). Combobox pattern: focus stays in the input, arrows move the
 * active option, Enter selects, Escape closes.
 */
const SearchBar = ({ onSearch, value, onQueryChange, placeholder, label, id }: SearchBarProps) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const reactId = useId().replace(/:/g, '');
  const inputId = id || `event-search-${reactId}`;
  const listId = `${inputId}-listbox`;
  const [internalQuery, setInternalQuery] = useState('');
  const query = value !== undefined ? value : internalQuery;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const focusedRef = useRef(false);
  // PRD 217: debounced autocomplete hook (300ms, stale-guarded, cached).
  const { suggestions, loading, isError: failed } = useEventSearch(query);
  useEffect(() => {
    if (query.trim().length < 2) { setOpen(false); return; }
    if (!loading && focusedRef.current) setOpen(true);
  }, [query, loading, suggestions]);
  useEffect(() => { setActive(-1); }, [suggestions]);

  const setQuery = (next: string) => {
    if (value === undefined) setInternalQuery(next);
    onQueryChange?.(next);
  };

  const handleSelect = (suggestion: SearchSuggestion) => {
    setOpen(false);
    onSearch?.(suggestion);
    navigate(eventPath(suggestion));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    } else if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault();
      setActive((a) => (a <= 0 ? suggestions.length - 1 : a - 1));
    } else if (e.key === 'Enter' && open && active >= 0 && suggestions[active]) {
      e.preventDefault();
      handleSelect(suggestions[active]);
    }
  };

  const showDropdown = open && query.trim().length >= 2;

  return (
    <div className="search-bar relative">
      {label && (
        <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-600">
          {label}
        </label>
      )}
      <input
        id={inputId}
        type="search"
        role="combobox"
        aria-expanded={showDropdown}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-autocomplete="list"
        aria-label={label ? undefined : 'Search events'}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => {
          focusedRef.current = true;
          if (suggestions.length || failed) setOpen(true);
        }}
        onBlur={() => {
          focusedRef.current = false;
          setTimeout(() => setOpen(false), 150);
        }}
        placeholder={placeholder || t('search.placeholder', 'Search events…')}
        className="min-h-[48px] w-full min-w-0 rounded-2xl border border-slate-300 bg-white px-4 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />
      {query.trim().length === 1 && (
        <p className="mt-1 text-xs text-slate-500">Type at least 2 characters to search.</p>
      )}
      {showDropdown && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Search suggestions"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border border-slate-200 bg-white shadow-lg"
        >
          {loading && (
            <li role="status" className="px-3 py-2 text-sm text-slate-500">
              Searching…
            </li>
          )}
          {!loading && failed && (
            <li role="alert" className="px-3 py-2 text-sm text-red-600">
              Search temporarily unavailable. Please try again.
            </li>
          )}
          {!loading && !failed && suggestions.length === 0 && (
            <li className="px-3 py-2 text-sm text-slate-500">No events found.</li>
          )}
          {suggestions.map((s, i) => {
            const organizerName =
              s.organizer_name ||
              (typeof s.organizer === 'object' ? s.organizer?.name : null);
            const date = s.start_datetime
              ? new Date(s.start_datetime).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : '';
            return (
              <li
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => handleSelect(s)}
                className={`cursor-pointer px-3 py-2 text-sm ${i === active ? 'bg-indigo-50' : ''}`}
              >
                <span className="block break-words font-medium text-slate-800">{s.title || 'Untitled Event'}</span>
                {(organizerName || date) && (
                  <span className="block text-xs text-slate-500">
                    {[organizerName, date].filter(Boolean).join(' · ')}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default SearchBar;
