import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from './Icon';
import { formatUserDate } from '../../../../lib/userPreferences';

const statusLabel = (status) =>
  String(status || 'confirmed')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

const RecentTickets = ({ tickets = [], loading = false, onViewAll }) => {
  const { t } = useTranslation();
  const heading = t('dashboard.recentTickets', { defaultValue: 'Recent Tickets' });
  if (loading) {
    return (
      <section className="dashboard-section" aria-label="Recent tickets">
        <h2 className="section-heading">{heading}</h2>
        <div className="tickets-list">
          {[1, 2].map((i) => (
            <div key={i} className="ticket-card-skeleton" aria-hidden="true" />
          ))}
        </div>
      </section>
    );
  }

  if (!tickets || tickets.length === 0) {
    return (
      <section className="dashboard-section" aria-label="Recent tickets">
        <h2 className="section-heading">{heading}</h2>
        <div className="empty-state empty-state-sm">
          <Icon name="ticket" size={40} className="empty-state-icon" />
          <h3 className="empty-state-title">No tickets yet</h3>
          <p className="empty-state-text">
            Your purchased tickets will appear here once you book an event.
          </p>
          <Link to="/events" className="btn-primary">
            {t('nav.browseEvents', { defaultValue: 'Browse Events' })}
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="dashboard-section" aria-label="Recent tickets">
      <h2 className="section-heading">{heading}</h2>
      <div className="tickets-list">
        {tickets.map((ticket) => (
          <article key={ticket.id} className="ticket-card">
            <div className="ticket-card-row">
              <div className="ticket-info">
                <h3 className="ticket-title">{ticket.eventTitle}</h3>
                <div className="ticket-meta">
                  <span className="ticket-meta-item">
                    <Icon name="calendar" size={13} />
                    <time dateTime={ticket.eventDate ?? undefined}>
                      {formatUserDate(ticket.eventDate)}
                    </time>
                  </span>
                  <span className="ticket-meta-item ticket-reference">
                    #{ticket.reference || ticket.id?.slice(-8)}
                  </span>
                </div>
              </div>
              <span className={`status-badge status-${ticket.status || 'confirmed'}`}>
                {statusLabel(ticket.status)}
              </span>
            </div>
          </article>
        ))}
      </div>
      {tickets.length > 0 &&
        (onViewAll ? (
          <button type="button" className="btn-text view-all-btn" onClick={onViewAll}>
            View All Tickets
            <Icon name="arrow-right" size={16} />
          </button>
        ) : (
          <Link to="/my-tickets" className="btn-text view-all-btn">
            View All Tickets
            <Icon name="arrow-right" size={16} />
          </Link>
        ))}
    </section>
  );
};

export default RecentTickets;
