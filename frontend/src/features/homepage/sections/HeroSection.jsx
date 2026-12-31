import React from 'react';
import { Link } from 'react-router-dom';
import DiscoverySection from './DiscoverySection';

const ArrowIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

// catalogueEmpty: no events are listed yet, so the hero leads with the
// organizer invitation instead of promising events that do not exist,
// and renders in the compact height variant.
const HeroSection = ({ catalogueEmpty = false, catalogueLoading = false, categoryNames = [] }) => {
  if (catalogueLoading) {
    return (
      <section className="hero hero--compact hero--loading" aria-busy="true" aria-label="Loading events">
        <div className="hero-background"><div className="hero-overlay" /></div>
        <div className="hero-inner">
          <div className="skeleton-text hero-skeleton-kicker" />
          <div className="skeleton-text hero-skeleton-headline" />
          <div className="skeleton-text hero-skeleton-sub" />
          <p className="hero-loading-label">Loading events…</p>
        </div>
      </section>
    );
  }
  if (catalogueEmpty) {
    return (
      <section className="hero hero--compact">
        <div className="hero-background">
          <div className="hero-overlay" />
        </div>
        <div className="hero-inner">
          <p className="hero-kicker"><span className="hero-kicker-dot" />EventIQ is opening its doors</p>
          <h1 className="hero-headline">
            Be the first to host an event.
          </h1>
          <p className="hero-subheadline">
            No events are listed yet — the first concerts, festivals, comedy shows and
            conferences on EventIQ will be the ones organizers publish now. Create yours
            and sell tickets from day one.
          </p>
          <div className="hero-actions">
            <Link to="/dashboard/become-organizer?intent=create" className="btn-hero-primary">
              Create an event
              <ArrowIcon />
            </Link>
            <a href="#newsletter" className="btn-hero-secondary">
              Notify me when events launch
            </a>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="hero">
      <div className="hero-background">
        <div className="hero-overlay" />
      </div>
      <div className="hero-inner">
        <p className="hero-kicker"><span className="hero-kicker-dot" />Your next great memory starts here</p>
        <h1 className="hero-headline">
          Make plans worth remembering.
        </h1>
        <p className="hero-subheadline">
          {categoryNames.length
            ? `Discover ${categoryNames.slice(0, 4).join(', ').toLowerCase()} and more happening around you.`
            : 'Discover events happening around you.'}
        </p>
        <DiscoverySection />
        <p className="hero-host-link">
          Organizing something?{' '}
          <Link to="/dashboard/become-organizer?intent=create">Host an event</Link>
        </p>
      </div>
    </section>
  );
};

export default HeroSection;
