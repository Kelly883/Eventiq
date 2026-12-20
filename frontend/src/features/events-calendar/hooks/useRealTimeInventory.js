import { useEffect, useState } from 'react';
import { eventsCalendarService } from '../services/eventsCalendarService';

/**
 * Availability for one event, refreshed by polling the public calendar
 * (no push channel exists for inventory; 30s matches the critical
 * React Query profile). Pass the event's start date to scope the query.
 */
export function useRealTimeInventory(eventId, eventDate, intervalMs = 30_000) {
  const [inventory, setInventory] = useState(null);
  const [loading, setLoading] = useState(Boolean(eventId));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!eventId || !eventDate) {
      setInventory(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    let hasLoaded = false;
    const load = async () => {
      try {
        const events = await eventsCalendarService.fetchDayEvents(eventDate);
        if (cancelled) return;
        const match = events.find((e) => String(e.id) === String(eventId));
        setInventory(
          match
            ? {
                totalAvailable: match.total_available,
                totalSold: match.total_sold,
                availabilityStatus: match.availability_status,
              }
            : null,
        );
        hasLoaded = true;
        setError(null);
      } catch (err) {
        // Poll failure after a good load: keep showing last known
        // availability, skip this update (step 227) instead of
        // blanking the card with an error.
        if (!cancelled && !hasLoaded) setError(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const timer = setInterval(load, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [eventId, eventDate, intervalMs]);

  return { inventory, loading, error };
}
