import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import Header from './Header';
import Footer from './Footer';
import HeroSection from './sections/HeroSection';
import DiscoverySection from './sections/DiscoverySection';
import TrendingSection from './sections/TrendingSection';
import CategorySection from './sections/CategorySection';
import UpcomingEventsSection from './sections/UpcomingEventsSection';
import OrganizerCTASection from './sections/OrganizerCTASection';
import TrustSection from './sections/TrustSection';
import NewsletterSection from './sections/NewsletterSection';
import { useTrendingEvents, useUpcomingEvents, useCategories } from './hooks/useHomepageData';
import { buildHomeJsonLd, useJsonLd } from '../events/utils/structuredData';

const Homepage = () => {
  const trending = useTrendingEvents();
  const upcoming = useUpcomingEvents();
  const categories = useCategories();
  const location = useLocation();

  // Organization + WebSite/SearchAction structured data (client-side).
  useJsonLd(
    'home',
    buildHomeJsonLd(typeof window !== 'undefined' ? window.location.origin : ''),
  );

  // Empty catalogue is a different homepage, not the populated funnel with
  // dead sections: only when both event queries succeeded and returned
  // nothing do we switch to the shorter organizer-first framing. Loading
  // keeps skeletons; errors keep their retry states.
  // Until inventory is known, show a neutral skeleton — never flash the
  // populated funnel (search + sections) and then swap to empty mode.
  const catalogueLoading =
    (trending.isLoading || upcoming.isLoading) &&
    !trending.data?.length &&
    !upcoming.data?.length;
  const catalogueEmpty =
    !trending.isLoading &&
    !upcoming.isLoading &&
    !trending.isError &&
    !upcoming.isError &&
    !(trending.data?.length) &&
    !(upcoming.data?.length);

  // Categories nav target: arriving from another page with /#categories
  // scrolls to the category section once it is in the DOM. Category data
  // loads async and changes page height, so retry briefly; the anchor
  // wrapper exists even while categories load or when there are none.
  useEffect(() => {
    if (location.hash !== '#categories') return undefined;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const scroll = () =>
      document
        .getElementById('categories')
        ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    scroll();
    const frame = requestAnimationFrame(scroll);
    const retry = setTimeout(scroll, 350);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(retry);
    };
  }, [location.hash]);

  return (
    <div className="homepage">
      <a className="skip-link" href="#homepage-main">Skip to content</a>
      <Header hasCategories={Boolean(categories.data?.length)} />
      <main id="homepage-main">
        <HeroSection catalogueEmpty={catalogueEmpty} catalogueLoading={catalogueLoading} />
        {catalogueLoading ? (
          <section className="section-container homepage-loading" aria-busy="true" aria-label="Loading events">
            <div className="skeleton-text" />
            <div className="categories-grid">
              {[1, 2, 3].map((i) => <div key={i} className="category-card skeleton" />)}
            </div>
          </section>
        ) : (
          <>
            {!catalogueEmpty && (
              <>
                <DiscoverySection />
                <TrendingSection />
              </>
            )}
            {(categories.data?.length > 0 || categories.isError) && (
              <div id="categories">
                <CategorySection />
              </div>
            )}
            {!catalogueEmpty && <UpcomingEventsSection />}
          </>
        )}
        {/* Empty catalogue: the compact hero is the single "Be the first to
            host an event" block; repeating the organizer CTA below it would
            say the same thing twice. */}
        {!catalogueEmpty && <OrganizerCTASection />}
        <TrustSection />
        <NewsletterSection />
      </main>
      <Footer />
    </div>
  );
};

export default Homepage;
