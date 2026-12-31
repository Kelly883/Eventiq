import React from 'react';
import { Link } from 'react-router-dom';
import { useUpcomingEvents, useTrendingEvents } from '../hooks/useHomepageData';
import { formatEventPrice } from './eventPrice';
import { eventPath } from '../../events/utils/eventUrl';

const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
});
const TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const MONTH_FORMATTER = new Intl.DateTimeFormat('en-US', { month: 'short' });
const DAY_FORMATTER = new Intl.DateTimeFormat('en-US', { day: '2-digit' });

const zonedFormat = (formatter, date, timeZone) => {
  if (!timeZone) return formatter.format(date);
  try { return new Intl.DateTimeFormat('en-US', { ...formatter.resolvedOptions(), timeZone }).format(date); }
  catch { return formatter.format(date); }
};
const getAvailabilityClass = (tickets) => {
  if (tickets == null) return 'unknown';
  if (tickets === 0) return 'sold-out';
  if (tickets <= 50) return 'low';
  return 'available';
};

const UpcomingEventsSection = () => {
  const { data: upcomingEvents, isLoading, isError, refetch } = useUpcomingEvents();
  const { data: trendingEvents } = useTrendingEvents();
  // Trending already shows its events as cards above; repeating the same
  // events in this list reads as padding on a small catalogue.
  const trendingIds = new Set((trendingEvents || []).map((event) => event.id));
  const visibleEvents = (upcomingEvents || []).filter((event) => !trendingIds.has(event.id));

  if (isLoading) {
    return (
      <section className="upcoming-section">
        <div className="section-container">
          <div className="section-header">
            <div>
              <p className="section-eyebrow">What's coming up</p>
              <h2 className="section-title">Upcoming events near you</h2>
              <p className="section-subtitle">Fresh tickets, new dates, live venues.</p>
            </div>
          </div>
          <div className="events-list">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="event-list-item skeleton">
                <div className="skeleton-thumb" />
                <div className="skeleton-content">
                  <div className="skeleton-title" />
                  <div className="skeleton-text" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (isError || !upcomingEvents?.length) {
    return (
      <section className="upcoming-section">
        <div className="section-container">
          <div className="section-header">
            <div>
              <p className="section-eyebrow">What's coming up</p>
              <h2 className="section-title">Upcoming events near you</h2>
              <p className="section-subtitle">Fresh tickets, new dates, live venues.</p>
            </div>
          </div>
          {isError ? (
            <div className="section-state" role="alert">
              <p>Upcoming events are unavailable right now.</p>
              <button type="button" className="section-state-retry" onClick={() => refetch()}>
                Retry
              </button>
            </div>
          ) : (
            <div className="section-state">
              <p>No upcoming events yet. Check back soon — new events will appear here as they are published.</p>
              <Link to="/events" className="section-state-retry">Browse events</Link>
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!visibleEvents.length) {
    return null;
  }

  return (
    <section className="upcoming-section">
      <div className="section-container">
        <div className="section-header">
          <div>
            <p className="section-eyebrow">What's coming up</p>
            <h2 className="section-title">Upcoming events near you</h2>
            <p className="section-subtitle">Fresh tickets, new dates, live venues.</p>
          </div>
        </div>
        <div className="events-list">
          {visibleEvents.map((event) => {
            const ticketsRemaining = event.tickets_remaining ?? event.ticketsRemaining ?? null;
            const start = event.start_datetime || event.start_date || event.date;
            const startDate = start ? new Date(start) : null;
            const isValidDate = startDate && !Number.isNaN(startDate.getTime());
            const venue = event.venue_name || event.venue?.name || event.venue || 'Venue TBA';
            const city = event.location || event.city || '';
            const rawPrice = event.ticket_price ?? event.min_price ?? null;
            const price = rawPrice != null && Number.isFinite(Number(rawPrice)) ? Number(rawPrice) : null;
            const isFree = event.is_free === true || price === 0;

            return (
              <article key={event.id} className="event-list-item">
                <Link to={eventPath(event)} className="event-list-link">
                  <time className="event-list-date" dateTime={isValidDate ? start : undefined}>
                    {isValidDate ? (
                      <>
                        <span className="event-list-date-month">{zonedFormat(MONTH_FORMATTER, startDate, event.timezone)}</span>
                        <span className="event-list-date-day">{zonedFormat(DAY_FORMATTER, startDate, event.timezone)}</span>
                      </>
                    ) : (
                      <span className="event-list-date-day tba">TBA</span>
                    )}
                  </time>
                  <div className="event-list-details">
                    <h3 className="event-list-title">{event.name || event.title || 'Untitled Event'}</h3>
                    <p className="event-list-venue">{venue}{city ? ` · ${city}` : ''}</p>
                  </div>
                  <div className="event-list-meta">
                    <span className="event-list-time">
                      {isValidDate ? zonedFormat(TIME_FORMATTER, startDate, event.timezone) : 'Time TBA'}
                    </span>
                    <span className="event-list-price">
                      {isFree ? 'Free' : price != null ? `From ${formatEventPrice(event, price)}` : 'See tickets'}
                    </span>
                  </div>
                  <span className={`availability ${getAvailabilityClass(ticketsRemaining)}`}>
                    {ticketsRemaining === 0 ? 'Sold out' : ticketsRemaining != null ? `${ticketsRemaining} tickets left` : 'Check availability'}
                  </span>
                  <span className="btn-grab-seats">
                    Grab seats
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                      <path d="M5 12h14M13 6l6 6-6 6" />
                    </svg>
                  </span>
                </Link>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
};

export default UpcomingEventsSection;