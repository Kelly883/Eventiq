import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import { formatUserDate } from '../../../../lib/userPreferences';
import { eventPath } from '../../../events/utils/eventUrl';

const UpcomingEvents = ({ events = [], totalCount, loading = false, onBrowseEvents }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const heading = t('dashboard.upcomingEvents', { defaultValue: 'Upcoming Events' });
  const handleBrowse = onBrowseEvents ?? (() => navigate('/events'));
  if (loading) {
    return (
      <section className="dashboard-section" aria-label="Upcoming events">
        <h2 className="section-heading">{heading}</h2>
        <div className="events-list">
          {[1, 2, 3].map((i) => (
            <div key={i} className="event-card-skeleton" aria-hidden="true" />
          ))}
        </div>
      </section>
    );
  }

  if (!events || events.length === 0) {
    return (
      <section className="dashboard-section" aria-label="Upcoming events">
        <h2 className="section-heading">{heading}</h2>
        <div className="empty-state">
          <Icon name="calendar" size={48} className="empty-state-icon" />
          <h3 className="empty-state-title">No upcoming events</h3>
          <p className="empty-state-text">
            Discover events that match your interests and book your spot.
          </p>
          <button type="button" className="btn-primary" onClick={handleBrowse}>
            {t('nav.browseEvents', { defaultValue: 'Browse Events' })}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="dashboard-section" aria-label="Upcoming events">
      <h2 className="section-heading">{heading}</h2>
      {typeof totalCount === 'number' && totalCount > events.length && (
        <p className="mb-3 text-sm text-slate-500">
          Showing {events.length} of {totalCount} upcoming events.{' '}
          <Link to="/my-tickets" className="font-semibold text-indigo-600 hover:underline">View all tickets</Link>
        </p>
      )}
      <div className="events-list">
        {events.map((event) => (
          <article key={event.id} className="event-card">
            <div className="event-card-image">
              {event.image ? (
                <img src={event.image} alt={event.title} className="event-card-img" />
              ) : (
                <div className="event-card-image-placeholder" aria-hidden="true" />
              )}
            </div>
            <div className="event-card-content">
              <h3 className="event-card-title">{event.title}</h3>
              {(event.isHappeningNow
                ?? (event.start_datetime && event.end_datetime
                  && new Date(event.start_datetime) <= new Date()
                  && new Date(event.end_datetime) > new Date())) && (
                <span className="mt-1 inline-flex w-fit items-center rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white">
                  Happening now
                </span>
              )}
              <div className="event-card-meta">
                <Icon name="calendar" size={14} />
                <time dateTime={event.start_datetime ?? undefined}>
                  {formatUserDate(event.start_datetime, { withTime: true, timeZone: event.timezone })}
                </time>
              </div>
              <p className="event-card-location">{event.location || 'Location TBA'}</p>
            </div>
            <Link to={eventPath(event)} className="btn-secondary event-card-cta" aria-label={`View details: ${event.title}`}>
              View Details
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
};

export default UpcomingEvents;
