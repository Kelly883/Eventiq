import React from 'react';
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
import { useTrendingEvents, useUpcomingEvents } from './hooks/useHomepageData';

const Homepage = () => {
  const trending = useTrendingEvents();
  const upcoming = useUpcomingEvents();

  // Empty catalogue is a different homepage, not the populated funnel with
  // dead sections: only when both event queries succeeded and returned
  // nothing do we switch to the shorter organizer-first framing. Loading
  // keeps skeletons; errors keep their retry states.
  const catalogueEmpty =
    !trending.isLoading &&
    !upcoming.isLoading &&
    !trending.isError &&
    !upcoming.isError &&
    !(trending.data?.length) &&
    !(upcoming.data?.length);

  return (
    <div className="homepage">
      <a className="skip-link" href="#homepage-main">Skip to content</a>
      <Header />
      <main id="homepage-main">
        <HeroSection catalogueEmpty={catalogueEmpty} />
        {!catalogueEmpty && (
          <>
            <DiscoverySection />
            <TrendingSection />
          </>
        )}
        <CategorySection />
        {!catalogueEmpty && <UpcomingEventsSection />}
        <OrganizerCTASection />
        <TrustSection />
        <NewsletterSection />
      </main>
      <Footer />
    </div>
  );
};

export default Homepage;
