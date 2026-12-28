import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import BrandLogo from '../common/components/BrandLogo';
import { useAuthContext } from '../auth/context/AuthContext';
import { getUserRoles, getDashboardTarget, getDashboardLabel } from '../../lib/authRoles';
import { organizerEntry } from '../organizer-onboarding/utils/organizerEntry';
import NotificationBell from '../notifications/components/NotificationBell';
import CartNavLink from '../checkout/components/CartNavLink';

const Header = ({ hasCategories = false }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { user } = useAuthContext();
  const isLoggedIn = Boolean(user);
  const roles = getUserRoles(user);

  // Mirrors PublicRoute's logged-in routing so the marketing header never
  // advertises "Sign in / Create account" to users who already have a session
  // (PublicRoute would just bounce them to a dashboard). Precedence:
  // admin -> organizer -> venue-only -> attendee.
  const dashboardTarget = getDashboardTarget(roles);
  const dashboardLabel = getDashboardLabel(roles);
  // Organizers create events; everyone else (incl. guests) starts
  // onboarding, which returns them after login.
  const entry = organizerEntry(user);

  // Two visual states: transparent white text over the hero, then a solid
  // white surface once scrolled. A 6px threshold keeps the swap from firing
  // on micro-scrolls. The .is-scrolled class drives the color inversion in CSS.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 6);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const location = useLocation();
  // Categories link only when a category section actually exists
  // (Homepage passes hasCategories); otherwise it scrolls nowhere useful.

  const handleNavClick = () => {
    setMobileMenuOpen(false);
  };

  // Categories scrolls to the homepage category section instead of opening
  // /events like Discover. From another page the /#categories link navigates
  // home and Homepage's hash effect scrolls; already home, scroll directly
  // (the hash would not change, so no effect would fire).
  const handleCategoriesClick = (event) => {
    setMobileMenuOpen(false);
    if (location.pathname !== '/') return;
    event.preventDefault();
    window.history.replaceState(null, '', '/#categories');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document
      .getElementById('categories')
      ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <header className={`header${scrolled ? ' is-scrolled' : ''}`}>
      <div className="header-container">
        <Link to="/" className="logo" aria-label="EventIQ home">
          <BrandLogo variant={scrolled ? 'light' : 'transparent'} />
        </Link>

        <nav className="nav-desktop" aria-label="Primary">
          <Link to="/events" className="nav-link">Discover</Link>
          {hasCategories && <Link to="/#categories" className="nav-link" onClick={handleCategoriesClick}>Categories</Link>}
          <Link to="/events/calendar" className="nav-link">Calendar</Link>
          <Link to={entry.to} className="nav-link">{entry.label}</Link>
          <CartNavLink className="nav-link" />
        </nav>

        <div className="nav-actions">
          {isLoggedIn ? (
            <>
              <NotificationBell />
              <Link to={dashboardTarget} className="btn-primary">{dashboardLabel}</Link>
            </>
          ) : (
            <>
              <Link to="/login" className="btn-text">Sign in</Link>
              <Link to="/register" className="btn-primary">Create account</Link>
            </>
          )}
        </div>

        <CartNavLink className="hidden header-cart-mobile" />
        <button
          className="mobile-menu-btn"
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          aria-label={mobileMenuOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={mobileMenuOpen}
          aria-controls="mobile-menu"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            {mobileMenuOpen ? (
              <path d="M18 6L6 18M6 6l12 12" />
            ) : (
              <>
                <path d="M3 12h18" />
                <path d="M3 6h18" />
                <path d="M3 18h18" />
              </>
            )}
          </svg>
        </button>
      </div>

      {mobileMenuOpen && (
        <nav className="mobile-menu" id="mobile-menu" aria-label="Mobile">
          <Link to="/events" className="mobile-nav-link" onClick={handleNavClick}>Discover</Link>
          {hasCategories && <Link to="/#categories" className="mobile-nav-link" onClick={handleCategoriesClick}>Categories</Link>}
          <Link to="/events/calendar" className="mobile-nav-link" onClick={handleNavClick}>Calendar</Link>
          <Link to={entry.to} className="mobile-nav-link" onClick={handleNavClick}>{entry.label}</Link>
          <CartNavLink className="mobile-nav-link" onClick={handleNavClick} />
          <Link to="/trust" className="mobile-nav-link" onClick={handleNavClick}>Trust &amp; Safety</Link>
          <div className="mobile-nav-actions">
            {isLoggedIn ? (
              <Link to={dashboardTarget} className="btn-primary" onClick={handleNavClick}>{dashboardLabel}</Link>
            ) : (
              <>
                <Link to="/login" className="btn-text" onClick={handleNavClick}>Sign in</Link>
                <Link to="/register" className="btn-primary" onClick={handleNavClick}>Create account</Link>
              </>
            )}
          </div>
        </nav>
      )}
    </header>
  );
};

export default Header;