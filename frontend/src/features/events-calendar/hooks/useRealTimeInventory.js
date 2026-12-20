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
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err);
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
