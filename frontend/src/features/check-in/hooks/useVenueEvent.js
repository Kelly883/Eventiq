import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/api';

/**
 * Validate the ?eventId= a check-in page was opened with and load the
 * event's real name/details from the scoped venue endpoint.
 *
 * A malformed id (e.g. a legacy corrupt "1,2") or a 404/403 is a
 * distinct not-found state — sub-pages must show it instead of
 * silently querying stats/history/export for a nonexistent event.
 */
export const isValidEventId = (eventId) =>
  eventId != null && eventId !== '' && /^\d+$/.test(String(eventId).trim());

export function useVenueEvent(eventId) {
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState('');

  const refetch = useCallback(async (silent = false) => {
    if (!eventId) {
      setEvent(null);
      setNotFound(false);
      setError('');
      setLoading(false);
      return null;
    }
    if (!isValidEventId(eventId)) {
      setEvent(null);
      setNotFound(true);
      setError('');
      setLoading(false);
      return null;
    }
    if (!silent) {
      setLoading(true);
      setNotFound(false);
      setError('');
    }
    try {
      const response = await api.get(`/venue/events/${eventId}`);
      const data = response.data?.data || response.data || null;
      setEvent(data);
      setNotFound(false);
      return data;
    } catch (err) {
      if (!silent) {
        setEvent(null);
        const status = err?.response?.status;
        if (status === 404 || status === 403) {
          setNotFound(true);
        } else {
          setError(err?.response?.data?.message || 'Failed to load event details. Please try again.');
        }
      }
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }, [eventId]);

  useEffect(() => { refetch(); }, [refetch]);

  return {
    event,
    eventName: event?.name || event?.title || null,
    loading,
    notFound,
    error,
    refetch,
  };
}

export default useVenueEvent;
