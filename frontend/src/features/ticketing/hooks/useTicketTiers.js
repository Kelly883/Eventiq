import { useState, useEffect, useCallback, useRef } from 'react';
import { ticketingService } from '../services/ticketingService';

export const useTicketTiers = (eventId) => {
  const [tiers, setTiers] = useState([]);
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestRef = useRef(0);

  const fetchTiers = useCallback(async () => {
    const requestId = ++requestRef.current;
    if (!eventId) {
      setError('Missing event ID');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { event: ev, tiers: t } = await ticketingService.getTicketTiers(eventId);
      // Step 333: a slow response for a previous event must not
      // overwrite the tiers of the event now on screen.
      if (requestRef.current !== requestId) return;
      setEvent(ev);
      setTiers(t);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(err?.response?.data?.message || err.message || 'Failed to load ticket tiers');
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    fetchTiers();
  }, [fetchTiers]);

  return { tiers, event, loading, error, refresh: fetchTiers, setTiers, setEvent };
};
