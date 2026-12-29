import React from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';

/**
 * Legacy standalone analytics routes redirect to the canonical nested
 * organizer routes, preserving the query string (date range / interval /
 * event_ids) exactly as given.
 *   /analytics/:eventId -> /organizer/events/:eventId/analytics
 *   /analytics          -> /organizer/analytics/compare (analytics home:
 *                          pick events there, or open one from your list)
 */
const AnalyticsRedirectPage = () => {
  const { eventId } = useParams();
  const location = useLocation();
  const target = eventId
    ? `/organizer/events/${encodeURIComponent(eventId)}/analytics${location.search}${location.hash}`
    : `/organizer/analytics/compare${location.search}${location.hash}`;
  return <Navigate to={target} replace />;
};

export default AnalyticsRedirectPage;
