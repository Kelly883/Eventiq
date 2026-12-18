import React, { useCallback, useMemo, useState } from 'react';

import CalendarGrid from '../components/calendar/CalendarGrid';
import type { CalendarApiEvent } from '../types';
import { toCalendarGridEvents } from '../utils/calendarEvents';
import DateHeader from '../components/calendar/DateHeader';
import EventCard from '../components/events/EventCard';
import AvailabilityIndicator from '../components/events/AvailabilityIndicator';
import FilterSidebar from '../components/filters/FilterSidebar';
import SearchBar from '../components/filters/SearchBar';

/**
 * Dev-only gallery that renders every events-calendar component in isolation
 * with mock data. Every callback is logged to window.__galleryLog so Playwright
 * tests can assert that interactions actually fired.
 *
 * Accessible at /calendar-components (DEV only).
 */

/* -------------------------------------------------------------------------- *
 * Callback log
 * -------------------------------------------------------------------------- */

type LogEntry = { name: string; payload: unknown };

declare global {
  interface Window {
    __galleryLog?: LogEntry[];
  }
}

function log(name: string, payload: unknown) {
  if (typeof window === 'undefined') return;
  window.__galleryLog = window.__galleryLog ?? [];
  window.__galleryLog.push({ name, payload });
  window.dispatchEvent(new CustomEvent('gallery:log'));
}

/* -------------------------------------------------------------------------- *
 * Mock data
 * -------------------------------------------------------------------------- */

// Mock rows in the exact CalendarEventResource shape returned by
// GET /events/public/calendar; grid events are derived through the same
// mapper the real page uses.
const apiEvents: CalendarApiEvent[] = [
  {
    id: 1, organizer_id: 7, title: 'Lagos Jazz Night',
    start_datetime: '2026-03-14T12:00:00', end_datetime: '2026-03-14T14:00:00',
    venue_name: 'Eko Convention Centre', venue_address: 'Lagos',
    status: 'published', category: 'Music', capacity: 200,
    total_available: 160, total_sold: 40, min_price: 5000, max_price: 15000,
    popularity: 40, availability_status: 'available',
    organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  },
  {
    id: 2, organizer_id: 7, title: 'Tech Summit 2026',
    start_datetime: '2026-03-17T12:00:00', end_datetime: '2026-03-17T14:00:00',
    venue_name: 'CoWork Hub', venue_address: 'Lagos',
    status: 'published', category: 'Tech', capacity: 100,
    total_available: 5, total_sold: 95, min_price: 2500, max_price: 2500,
    popularity: 95, availability_status: 'low_stock',
    organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  },
  {
    id: 3, organizer_id: 7, title: 'Sold Out Conference',
    start_datetime: '2026-03-20T12:00:00', end_datetime: '2026-03-20T14:00:00',
    venue_name: 'Grand Ballroom', venue_address: 'Lagos',
    status: 'published', category: 'Gala', capacity: 100,
    total_available: 0, total_sold: 100, min_price: 15000, max_price: 15000,
    popularity: 100, availability_status: 'sold_out',
    organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  },
  {
    id: 4, organizer_id: 7, title: 'Art Exhibition',
    start_datetime: '2026-03-28T12:00:00', end_datetime: '2026-03-28T14:00:00',
    venue_name: 'Gallery One', venue_address: 'Lagos',
    status: 'published', category: 'Art', capacity: 50,
    total_available: 45, total_sold: 5, min_price: null, max_price: null,
    popularity: 5, availability_status: 'available',
    organizer: null,
  },
  {
    id: 5, organizer_id: 7, title: 'Poetry Slam',
    start_datetime: '2026-03-28T12:00:00', end_datetime: '2026-03-28T14:00:00',
    venue_name: null, venue_address: null,
    status: 'published', category: null, capacity: 80,
    total_available: 0, total_sold: 0, min_price: null, max_price: null,
    popularity: 0, availability_status: 'unavailable',
    organizer: null,
  },
];

const calendarEvents = toCalendarGridEvents(apiEvents);
const cardEvents = apiEvents.slice(0, 3);

const searchResults = [
  { id: 1, title: 'Lagos Jazz Night', organizerName: 'Amaka Okonkwo', category: 'Music' },
  { id: 2, title: 'Jazz Brunch Rooftop', organizerName: 'The Jazz Collective', category: 'Food' },
  { id: 3, title: 'Tech Summit 2026', organizerName: 'DevCon Africa', category: 'Tech' },
];

export const CalendarComponentsGallery = () => {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResultsVisible, setSearchResultsVisible] = useState<any[]>([]);

  const handleSearch = useCallback(
    (query: string) => {
      log('search:query', { query });
      const q = query.trim().toLowerCase();
      if (q.length < 2) {
        setSearchResultsVisible([]);
        return;
      }
      setSearchResultsVisible(
        searchResults.filter((r) => r.title.toLowerCase().includes(q))
      );
    },
    []
  );

  const handleSelectResult = useCallback(
    (result: any) => {
      log('search:select', { id: result.id, title: result.title });
      setSearchQuery(result.title);
      setSearchResultsVisible([]);
    },
    []
  );

  return (
    <div data-testid="gallery-root" className="space-y-8 p-4 md:p-6 max-w-5xl mx-auto">
      <h1 className="text-2xl font-bold">Calendar Components Gallery</h1>
      <p className="text-sm text-gray-500">
        Mock data. Every interaction is logged below.
      </p>

      {/* ---------- CalendarGrid ---------- */}
      <section
        id="sec-calendar"
        data-testid="section-calendar-grid"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">CalendarGrid</h2>
        <div style={{ maxWidth: 900 }}>
          <CalendarGrid
            events={calendarEvents}
            onDateSelect={(date: string) => log('calendar:dateSelect', { date })}
            onViewChange={(view: 'month' | 'week' | 'day') =>
              log('calendar:viewChange', { view })
            }
            view="month"
          />
        </div>
        <p className="text-xs text-gray-500 mt-2">
          Left border color shows the day's best availability
          (green/amber/red/grey); sold-out events are struck through.
        </p>
      </section>

      {/* ---------- DateHeader ---------- */}
      <section
        id="sec-dateheaders"
        data-testid="section-date-header"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">DateHeader</h2>
        <div className="flex flex-wrap gap-4">
          {calendarEvents.slice(0, 3).map((ev) => (
            <div key={ev.id} data-testid={`dateheader-${ev.id}`}>
              <DateHeader
                date={ev.resource.start_datetime.split('T')[0]}
                eventCount={1}
              />
            </div>
          ))}
          <div data-testid="dateheader-multi">
            <DateHeader date="2026-03-28" eventCount={2} />
          </div>
        </div>
      </section>

      {/* ---------- EventCard ---------- */}
      <section
        id="sec-eventcards"
        data-testid="section-event-card"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">EventCard</h2>
        <div className="flex flex-wrap gap-4">
          {cardEvents.map((ev) => (
            <div key={ev.id} data-testid={`eventcard-${ev.id}`} style={{ width: 280 }}>
              <EventCard
                event={ev}
                onClick={() => log('eventcard:click', { id: ev.id })}
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-500 mt-2">
          Fields from CalendarEventResource: title, organizer displayName,
          start/end datetime, venue_name, min_price, availability_status.
        </p>
      </section>

      {/* ---------- AvailabilityIndicator ---------- */}
      <section
        id="sec-availability"
        data-testid="section-availability"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">AvailabilityIndicator</h2>
        <div className="flex flex-wrap gap-6 items-end">
          <div data-testid="indicator-available">
            <AvailabilityIndicator availability="available" ticketsRemaining={45} />
          </div>
          <div data-testid="indicator-low">
            <AvailabilityIndicator availability="low_stock" ticketsRemaining={12} />
          </div>
          <div data-testid="indicator-soldout">
            <AvailabilityIndicator availability="sold_out" />
          </div>
          <div data-testid="indicator-undefined">
            <AvailabilityIndicator availability="available" />
          </div>
        </div>
      </section>

      {/* ---------- FilterSidebar ---------- */}
      <section
        id="sec-filters"
        data-testid="section-filter-sidebar"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">FilterSidebar</h2>
        <div style={{ maxWidth: 360 }}>
          <FilterSidebar
            categories={['Music', 'Tech', 'Food', 'Sports']}
            selectedCategory={null}
            onCategoryChange={(category) =>
              log('filter:category', { category })
            }
            priceRange={{ min: 0, max: 200 }}
            onPriceChange={(range) => log('filter:price', range)}
            location=""
            onLocationChange={(location) =>
              log('filter:location', { location })
            }
            onClearFilters={() => log('filter:clear', {})}
          />
        </div>
      </section>

      {/* ---------- SearchBar ---------- */}
      <section
        id="sec-search"
        data-testid="section-search-bar"
        className="border rounded-xl p-4 md:p-6"
      >
        <h2 className="text-lg font-semibold mb-3">SearchBar</h2>
        <div style={{ maxWidth: 420 }}>
          <SearchBar
            placeholder="Search events..."
            onSearch={handleSearch}
            onSelectResult={handleSelectResult}
          />
          {searchResultsVisible.length > 0 && (
            <p className="text-xs text-gray-500 mt-2">
              Results: {searchResultsVisible.map((r) => r.title).join(', ')}
            </p>
          )}
          <p className="text-xs text-gray-500 mt-2">
            Debounced (300 ms), arrow-key navigable, Enter/Escape supported.
          </p>
        </div>
      </section>

      {/* ---------- Callback log ---------- */}
      <section className="border rounded-xl p-4 md:p-6">
        <h2 className="text-lg font-semibold mb-3">Callback log</h2>
        <pre
          data-testid="cb-log"
          className="bg-gray-900 text-gray-300 rounded p-3 text-xs overflow-auto max-h-64"
        >
          {JSON.stringify(window.__galleryLog ?? [], null, 2)}
        </pre>
      </section>
    </div>
  );
};

export default CalendarComponentsGallery;
