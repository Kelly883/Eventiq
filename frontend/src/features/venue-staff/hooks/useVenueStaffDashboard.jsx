import { useState, useEffect, useCallback } from 'react';
import { fetchVenueEvents, venueErrorMessage } from '../venueApi';

/**
 * Scoped venue door-staff events + summary from GET /venue/events.
 * Counts come from the API summary — never hardcoded, never derived
 * from the public event list (which hides private/draft assignments).
 */
export function useVenueStaffDashboard({ page = 1 } = {}) {
  const [events, setEvents] = useState([]);
  const [summary, setSummary] = useState(null);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchVenueEvents({ page });
      setEvents(result.events);
      setSummary(result.summary);
      setLastPage(Math.max(1, result.lastPage));
    } catch (err) {
      setError(venueErrorMessage(err, 'Failed to load venue events'));
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  return { events, summary, lastPage, loading, error, refetch };
}
