import { useEffect, useState } from 'react';
import { eventsCalendarService } from '../services/eventsCalendarService';

/**
 * Availability for one event, refreshed by polling the public calendar
 * (no push channel exists for inventory; 30s matches the critical
 * React Query profile). Pass the event's start date to scope the query.
 */
export function useRealTimeInventory(eventId, eventDate, intervalMs = 30_000, { enabled = true } = {}) {
  const [inventory, setInventory] = useState(null);
  const [loading, setLoading] = useState(Boolean(eventId));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!enabled || !eventId || !eventDate) {
      setInventory(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    let hasLoaded = false;
    let inFlight = false;
    const load = async () => {
      // Finding #88: never overlap polls.
      if (inFlight) return;
      inFlight = true;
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
        inFlight = false;
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      load();
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [eventId, eventDate, intervalMs, enabled]);

  return { inventory, loading, error };
}

/**
 * Step 227 day-modal inventory polling: while `enabled` (modal open)
 * poll the day endpoint every 30s and hand fresh rows to onUpdate so
 * the page can merge availability into its events. Closing the modal
 * (enabled=false / unmount) stops the interval; hidden tabs skip a
 * tick; a failed poll is silent (last good availability stays).
 */
export function useDayInventoryPolling(dateKey, { enabled = true, intervalMs = 30_000, onUpdate } = {}) {
  useEffect(() => {
    if (!enabled || !dateKey) return undefined;
    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      // Finding #88: never overlap polls.
      if (inFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      inFlight = true;
      try {
        const events = await eventsCalendarService.fetchDayEvents(dateKey);
        if (!cancelled) onUpdate?.(events);
      } catch { /* silent: keep last good availability */ } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(poll, intervalMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [dateKey, enabled, intervalMs, onUpdate]);
}
