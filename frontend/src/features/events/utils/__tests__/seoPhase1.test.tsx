import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, loading: false }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventDetailPage from '../../pages/EventDetailPage';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../../pages/EventBrowsePage';
import { CartProvider } from '../../../checkout/context/CartContext';
import { eventPath, parseEventIdParam, slugifyEventText } from '../eventUrl';
import {
  buildBrowseItemListJsonLd,
  buildEventDetailJsonLd,
  buildEventJsonLd,
  buildHomeJsonLd,
  serializeJsonLd,
  useJsonLd,
} from '../structuredData';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const ORIGIN = 'https://eventiq.example';
const NOW = new Date('2026-12-30T00:00:00Z');

const EVENT = {
  id: 5,
  slug: 'lagos-jazz-night',
  title: 'Lagos Jazz Night </script><script>alert(1)</script>',
  description: '<p>Live <b>jazz</b> &amp; soul</p>',
  category: { id: 1, name: 'Music', slug: 'music' },
  image_url: 'https://example.com/jazz.jpg',
  start_datetime: '2027-01-10T18:00:00+01:00',
  end_datetime: '2027-01-10T22:00:00+01:00',
  timezone: 'Africa/Lagos',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Victoria Island, Lagos',
  latitude: 6.4281,
  longitude: 3.4219,
  is_public: true,
  status: 'published',
  organizer: { id: 7, name: 'Amaka Okonkwo', is_public: true },
  ticket_tiers: [
    {
      id: 11, name: 'Regular', effective_price: 4000, currency: 'NGN',
      remaining: 10, sold_out: false, is_visible: true, status: 'published',
    },
    {
      id: 12, name: 'VIP', effective_price: 20000, currency: 'NGN',
      remaining: 0, sold_out: true, is_visible: true, status: 'published',
    },
  ],
};

describe('eventPath / parseEventIdParam', () => {
  it('builds slug-id paths, preferring the frozen API slug over the title', () => {
    expect(eventPath(EVENT)).toBe('/events/lagos-jazz-night-5');
    // Title edited after publish: stored slug still wins (no URL churn).
    expect(eventPath({ ...EVENT, title: 'Totally Renamed Show' }))
      .toBe('/events/lagos-jazz-night-5');
    // Slug already carrying the id is not doubled.
    expect(eventPath({ id: 5, slug: 'lagos-jazz-night-5' }))
      .toBe('/events/lagos-jazz-night-5');
  });

  it('falls back to a title slug, then to neutral event, for slug-less rows', () => {
    expect(eventPath({ id: 13, title: 'Lagos Sunset Live: Afrobeats & Highlife!' }))
      .toBe('/events/lagos-sunset-live-afrobeats-and-highlife-13');
    expect(eventPath({ id: 9 })).toBe('/events/event-9');
    expect(eventPath({ id: 9, title: 'Café Über Night' })).toBe('/events/cafe-uber-night-9');
    expect(slugifyEventText('  --A  B-- ')).toBe('a-b');
    expect(eventPath({})).toBe('/events');
    expect(eventPath(null)).toBe('/events');
  });

  it('resolves legacy, canonical and wrong-slug params by trailing id', () => {
    expect(parseEventIdParam('5')).toBe(5);
    expect(parseEventIdParam('lagos-jazz-night-5')).toBe(5);
    expect(parseEventIdParam('totally-wrong-slug-5')).toBe(5);
    expect(parseEventIdParam('show-2027-5')).toBe(5);
    expect(parseEventIdParam('005')).toBe(5);
    expect(parseEventIdParam('no-such-event')).toBeNull();
    expect(parseEventIdParam('event-0')).toBeNull();
    expect(parseEventIdParam('5abc')).toBeNull();
    expect(parseEventIdParam(undefined)).toBeNull();
  });
});

describe('structured data builders', () => {
  it('Event+Breadcrumb: canonical url, offers availability, no inventory claim', () => {
    const data = buildEventDetailJsonLd(EVENT, ORIGIN, NOW) as any;
    const [event, breadcrumb] = data['@graph'];
    expect(event['@type']).toBe('Event');
    expect(event.url).toBe(`${ORIGIN}/events/lagos-jazz-night-5`);
    expect(event.description).toBe('Live jazz & soul');
    expect(event.location).toMatchObject({
      '@type': 'Place',
      name: 'Eko Convention Centre',
      address: { '@type': 'PostalAddress', streetAddress: 'Victoria Island, Lagos' },
      geo: { '@type': 'GeoCoordinates', latitude: 6.4281, longitude: 3.4219 },
    });
    expect(event.organizer).toEqual({
      '@type': 'Organization', name: 'Amaka Okonkwo', url: `${ORIGIN}/o/7`,
    });
    expect(event.offers).toEqual([
      expect.objectContaining({
        price: 4000, priceCurrency: 'NGN', availability: 'https://schema.org/InStock',
      }),
      expect.objectContaining({
        price: 20000, priceCurrency: 'NGN', availability: 'https://schema.org/SoldOut',
      }),
    ]);
    // No stale inventory counts anywhere in the payload.
    expect(JSON.stringify(data)).not.toContain('inventoryLevel');
    expect(JSON.stringify(data)).not.toContain('remaining');
    expect(breadcrumb['@type']).toBe('BreadcrumbList');
    expect(breadcrumb.itemListElement.map((i: any) => [i.position, i.name])).toEqual([
      [1, 'Home'], [2, 'Events'], [3, 'Music'],
      [4, 'Lagos Jazz Night </script><script>alert(1)</script>'],
    ]);
    expect(breadcrumb.itemListElement[2].item).toBe(`${ORIGIN}/events?category=music`);
  });

  it('escapes </script> while staying valid JSON', () => {
    const serialized = serializeJsonLd(buildEventDetailJsonLd(EVENT, ORIGIN, NOW));
    expect(serialized).not.toContain('</script>');
    expect(serialized).not.toContain('<script>');
    expect(JSON.parse(serialized)['@graph'][0].name).toContain('</script>');
  });

  it('reuses public visibility: private/draft events and private organizers omitted', () => {
    expect(buildEventJsonLd({ ...EVENT, is_public: false }, ORIGIN, NOW)).toBeNull();
    expect(buildEventJsonLd({ ...EVENT, status: 'draft' }, ORIGIN, NOW)).toBeNull();
    const privateOrganizer = buildEventJsonLd(
      { ...EVENT, organizer: { id: null, name: 'Secret Name', is_public: false } },
      ORIGIN, NOW,
    ) as any;
    expect(privateOrganizer.organizer).toBeUndefined();
    expect(JSON.stringify(privateOrganizer)).not.toContain('Secret Name');
  });

  it('availability: pre-order before sales start; no offers without tiers/currency/after end', () => {
    const preorder = buildEventJsonLd({
      ...EVENT,
      ticket_tiers: [{
        id: 1, name: 'Early', effective_price: 1000, currency: 'NGN',
        remaining: 5, sold_out: false, sales_start_date: '2027-01-01T00:00:00Z',
      }],
    }, ORIGIN, NOW) as any;
    expect(preorder.offers[0].availability).toBe('https://schema.org/PreOrder');
    expect(preorder.offers[0].validFrom).toBe('2027-01-01T00:00:00Z');

    expect((buildEventJsonLd({ ...EVENT, ticket_tiers: [] }, ORIGIN, NOW) as any).offers)
      .toBeUndefined();
    expect((buildEventJsonLd({
      ...EVENT,
      ticket_tiers: [{ id: 1, effective_price: 1000, remaining: 5, sold_out: false }],
    }, ORIGIN, NOW) as any).offers).toBeUndefined();
    const ended = buildEventJsonLd(EVENT, ORIGIN, new Date('2027-02-01T00:00:00Z')) as any;
    expect(ended.offers).toBeUndefined();
  });

  it('home: Organization + WebSite SearchAction targeting browse ?q=', () => {
    const data = buildHomeJsonLd(ORIGIN) as any;
    const [org, site] = data['@graph'];
    expect(org).toMatchObject({ '@type': 'Organization', name: 'EventIQ', url: `${ORIGIN}/` });
    expect(site['@type']).toBe('WebSite');
    expect(site.potentialAction).toMatchObject({
      '@type': 'SearchAction',
      target: { urlTemplate: `${ORIGIN}/events?q={search_term_string}` },
      'query-input': 'required name=search_term_string',
    });
  });

  it('browse ItemList: loaded public events only, deduped, canonical urls', () => {
    const data = buildBrowseItemListJsonLd([
      EVENT,
      { ...EVENT }, // duplicate id
      { id: 6, title: 'Abuja Soul Session', start_datetime: '2027-02-01T19:00:00+01:00' },
      { id: 7, title: 'Hidden', is_public: false },
      { id: 8, title: 'Draft', status: 'draft' },
    ], ORIGIN) as any;
    expect(data['@type']).toBe('ItemList');
    expect(data.numberOfItems).toBe(2);
    expect(data.itemListElement.map((i: any) => [i.position, i.item.url])).toEqual([
      [1, `${ORIGIN}/events/lagos-jazz-night-5`],
      [2, `${ORIGIN}/events/abuja-soul-session-6`],
    ]);
    expect(buildBrowseItemListJsonLd([], ORIGIN)).toBeNull();
  });

  it('useJsonLd injects one escaped script and removes it on unmount', () => {
    const Probe = () => {
      useJsonLd('probe', buildEventDetailJsonLd(EVENT, ORIGIN, NOW));
      return null;
    };
    const { unmount } = render(<Probe />);
    const script = document.head.querySelector('script[data-eventiq-jsonld="probe"]');
    expect(script).not.toBeNull();
    expect(script?.textContent).not.toContain('</script>');
    expect(JSON.parse(script?.textContent || '{}')['@graph'][0]['@type']).toBe('Event');
    unmount();
    expect(document.head.querySelector('script[data-eventiq-jsonld="probe"]')).toBeNull();
  });
});

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="loc">{`${location.pathname}${location.search}`}</div>;
};

function renderDetail(entry: string) {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events/5') return Promise.resolve({ data: { data: EVENT } });
    if (url === '/events/5/related') return Promise.resolve({ data: { data: [] } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <CartProvider>
        <LocationProbe />
        <Routes>
          <Route path="/events/:eventId" element={<EventDetailPage />} />
        </Routes>
      </CartProvider>
    </MemoryRouter>,
  );
}

describe('EventDetailPage canonical slug-id routing + JSON-LD', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.head.querySelectorAll('script[data-eventiq-jsonld], link[rel="canonical"]')
      .forEach((node) => node.remove());
  });

  it.each([
    '/events/5',
    '/events/totally-wrong-slug-5',
    '/events/lagos-jazz-night-5',
  ])('%s resolves by id and replaces to canonical (query kept)', async (entry) => {
    renderDetail(`${entry}?utm_source=test`);
    expect(await screen.findByRole('heading', { name: /Lagos Jazz Night/ }))
      .toBeInTheDocument();
    // API only ever sees the numeric id.
    expect(mockedApi.get).toHaveBeenCalledWith('/events/5');
    await waitFor(() => expect(screen.getByTestId('loc'))
      .toHaveTextContent('/events/lagos-jazz-night-5?utm_source=test'));

    const script = document.head
      .querySelector('script[data-eventiq-jsonld="event-detail"]');
    expect(script).not.toBeNull();
    expect(script?.textContent).not.toContain('</script>');
    const graph = JSON.parse(script?.textContent || '{}')['@graph'];
    expect(graph.map((node: any) => node['@type'])).toEqual(['Event', 'BreadcrumbList']);
    expect(graph[0].url).toContain('/events/lagos-jazz-night-5');
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'))
      .toContain('/events/lagos-jazz-night-5');
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute('content'))
      .toContain('/events/lagos-jazz-night-5');
  });

  it('param without a trailing id is not-found without an API call', async () => {
    renderDetail('/events/no-such-event');
    expect(await screen.findByRole('heading', { name: 'Event not found' }))
      .toBeInTheDocument();
    expect(mockedApi.get).not.toHaveBeenCalled();
    expect(document.head.querySelector('script[data-eventiq-jsonld="event-detail"]'))
      .toBeNull();
  });
});


describe('EventBrowsePage ItemList JSON-LD + slug navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.head.querySelectorAll('script[data-eventiq-jsonld]')
      .forEach((node) => node.remove());
  });

  it('injects ItemList for loaded results and navigates cards to slug-id', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/events') {
        return Promise.resolve({
          data: {
            data: [{
              id: 5, slug: 'lagos-jazz-night', title: 'Lagos Jazz Night',
              start_datetime: '2027-01-10T18:00:00+01:00',
              venue_name: 'Eko Convention Centre', ticket_price: 4000,
              currency: 'NGN', tickets_remaining: 10, is_public: true,
              status: 'published',
              ticket_tiers: [{ id: 11, name: 'Regular', price: 4000, currency: 'NGN' }],
            }],
            meta: { current_page: 1, last_page: 1, per_page: 12, total: 1 },
          },
        });
      }
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      if (url === '/events/public/filters') {
        return Promise.resolve({ data: { data: { categories: [] } } });
      }
      if (url === '/favorites/ids') return Promise.resolve({ data: { data: { ids: [] } } });
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
    render(
      <MemoryRouter initialEntries={['/events']}>
        <LocationProbe />
        <EventBrowsePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    await waitFor(() => {
      const script = document.head
        .querySelector('script[data-eventiq-jsonld="browse-item-list"]');
      expect(script).not.toBeNull();
      const data = JSON.parse(script?.textContent || '{}');
      expect(data['@type']).toBe('ItemList');
      expect(data.numberOfItems).toBe(1);
      expect(data.itemListElement[0].item.url).toContain('/events/lagos-jazz-night-5');
    });
    fireEvent.click(screen.getByText('Lagos Jazz Night'));
    await waitFor(() => expect(screen.getByTestId('loc'))
      .toHaveTextContent('/events/lagos-jazz-night-5'));
  });
});
