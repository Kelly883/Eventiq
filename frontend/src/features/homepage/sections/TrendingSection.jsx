import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTrendingEvents } from '../hooks/useHomepageData';
import { formatEventPrice } from './eventPrice';
import { eventPath } from '../../events/utils/eventUrl';

const EVENT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});
const EVENT_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

// Event-zone wall time: a Lagos 6 PM show must read 6:00 PM wherever the
// visitor is, matching the event page. Falls back to viewer zone only
// when the event carries no timezone.
const zoned = (formatter, dateString, timeZone) => {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '';
  if (!timeZone) return formatter.format(date);
  try {
    return new Intl.DateTimeFormat('en-US', { ...formatter.resolvedOptions(), timeZone }).format(date);
  } catch { return formatter.format(date); }
};
const formatDate = (d, tz) => zoned(EVENT_DATE_FORMATTER, d, tz);
const formatTime = (d, tz) => zoned(EVENT_TIME_FORMATTER, d, tz);

// Branded placeholder for events without imagery: category-tinted brand
// gradient + category label, never a stock photo passed off as the event.
const CATEGORY_GRADIENTS = [
  [/music|concert|festival|nightlife|party/i, 'music'],
  [/comedy|theat|arts|film/i, 'arts'],
  [/sport/i, 'sports'],
  [/conference|business|tech|workshop/i, 'business'],
  [/food|drink/i, 'food'],
];

const categoryOf = (event) => {
  const raw = event.category_name || event.category;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object' && raw.name) return raw.name;
  return null;
};

const CategoryPlaceholder = ({ event }) => {
  const category = categoryOf(event);
  const variant = CATEGORY_GRADIENTS.find(([pattern]) => category && pattern.test(category))?.[1];
  return (
    <div
      className={`event-image event-image--placeholder${variant ? ` event-image--placeholder-${variant}` : ''}`}
      data-category={category || undefined}
    >
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6z" />
        <path d="M13 5v2M13 11v2M13 17v2" />
      </svg>
      <span>{category || 'Event image coming soon'}</span>
    </div>
  );
};

// "Live this week" is a claim about the data: only use it when every
// trending event actually starts within the next seven days.
const isLiveThisWeek = (events) => {
  if (!events?.length) return false;
  const now = Date.now();
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  return events.every((event) => {
    const start = new Date(event.start_datetime || event.start_date || event.date).getTime();
    return Number.isFinite(start) && start >= now - 24 * 60 * 60 * 1000 && start <= now + weekMs;
  });
};

const EventCard = ({ event }) => {
  const [imageFailed, setImageFailed] = useState(false);
  const ticketsRemaining = event.tickets_remaining ?? event.ticketsRemaining ?? null;

  // Real imagery only: a stock photo on a real listing misleads, so a
  // missing image gets a labelled brand gradient instead.
  const imageUrl = event.banner_image_url || event.image_url || event.image || null;

  const venue = event.venue_name || event.venue?.name || event.venue || 'Venue TBA';
  const city = event.location || event.city || '';
  const start = event.start_datetime || event.start_date || event.date;
  const rawPrice = event.ticket_price ?? event.min_price ?? null;
  const price = rawPrice != null && Number.isFinite(Number(rawPrice)) ? Number(rawPrice) : null;
  const isFree = event.is_free === true || price === 0;
  const dateLabel = formatDate(start, event.timezone);
  const timeLabel = formatTime(start, event.timezone);

  const badge = ticketsRemaining === 0
    ? { text: 'Sold Out', className: 'sold-out' }
    : event.is_featured || event.isFeatured
      ? { text: 'Featured', className: 'featured' }
      : null;

  // Unknown count must not promise availability.
  const availability = ticketsRemaining == null
    ? { label: 'Check availability', className: 'unknown' }
    : ticketsRemaining === 0
      ? { label: 'Sold out', className: 'sold-out' }
      : ticketsRemaining <= 30
        ? { label: `${ticketsRemaining} tickets left`, className: 'low' }
        : { label: `${ticketsRemaining} tickets left`, className: 'available' };

  return (
    <article className="event-card">
      <Link to={eventPath(event)} className="event-card-link">
        <div className="event-image-container">
          {imageUrl && !imageFailed ? (
            <img className="event-image" src={imageUrl} alt="" loading="lazy" onError={() => setImageFailed(true)} />
          ) : (
            <CategoryPlaceholder event={event} />
          )}
          {badge && (
            <span className={`event-badge ${badge.className}`}>{badge.text}</span>
          )}
        </div>
        <div className="event-details">
          <h3 className="event-title">{event.name || event.title || 'Untitled Event'}</h3>
          <div className="event-meta">
            <div className="meta-row meta-row-date">
              {(dateLabel || timeLabel) &&
                <span>{[dateLabel, timeLabel].filter(Boolean).join(' · ')}</span>}
              {!dateLabel && !timeLabel && <span>Date TBA</span>}
            </div>
            <div className="meta-row meta-row-venue">
              <span>{venue}{city ? ` · ${city}` : ''}</span>
            </div>
          </div>
          <div className="event-footer">
            <div className="event-price">
              {price != null && price > 0 && <span className="price-label">From</span>}
              <span className="price-value">
                {isFree ? 'Free' : formatEventPrice(event, price)}
              </span>
            </div>
            <span className={`availability ${availability.className}`}>{availability.label}</span>
          </div>
          <span className="event-card-cta">
            View event
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </span>
        </div>
      </Link>
    </article>
  );
};

const TrendingSection = () => {
  const { data: trendingEvents, isLoading, isError, refetch } = useTrendingEvents();
  const eyebrow = isLiveThisWeek(trendingEvents) ? 'Live this week' : 'Popular events';

  if (isLoading) {
    return (
      <section className="trending-section">
        <div className="section-container">
          <div className="section-header">
            <div>
              <p className="section-eyebrow">{eyebrow}</p>
              <h2 className="section-title">Trending now</h2>
              <p className="section-subtitle">Discover the events people are talking about.</p>
            </div>
          </div>
          <div className="events-grid">
            {[1, 2, 3].map((i) => (
              <div key={i} className="event-card skeleton">
                <div className="skeleton-image" />
                <div className="skeleton-content">
                  <div className="skeleton-title" />
                  <div className="skeleton-text" />
                  <div className="skeleton-text short" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    );
  }

  // Error and empty are different truths: an error offers a retry, an
  // empty catalogue says so instead of vanishing after the skeleton.
  if (isError || !trendingEvents?.length) {
    return (
      <section className="trending-section">
        <div className="section-container">
          <div className="section-header">
            <div>
              <p className="section-eyebrow">{eyebrow}</p>
              <h2 className="section-title">Trending now</h2>
              <p className="section-subtitle">Discover the events people are talking about.</p>
            </div>
          </div>
          {isError ? (
            <div className="section-state" role="alert">
              <p>Trending events are unavailable right now.</p>
              <button type="button" className="section-state-retry" onClick={() => refetch()}>
                Retry
              </button>
            </div>
          ) : (
            <div className="section-state">
              <p>No trending events yet. New events will appear here as they are published.</p>
              <Link to="/events" className="section-state-retry">Browse events</Link>
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="trending-section">
      <div className="section-container">
        <div className="section-header">
          <div>
            <p className="section-eyebrow">{eyebrow}</p>
            <h2 className="section-title">Trending now</h2>
            <p className="section-subtitle">Discover the events people are talking about.</p>
          </div>
          <Link to="/events" className="section-link">
            View all events
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </Link>
        </div>
        <div className="events-grid">
          {trendingEvents.map((event) => (
            <EventCard key={event.id} event={event} />
          ))}
        </div>
      </div>
    </section>
  );
};

export default TrendingSection;