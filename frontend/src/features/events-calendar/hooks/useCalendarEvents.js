import { useCallback, useEffect, useRef, useState } from 'react';
import { eventsCalendarService } from '../services/eventsCalendarService';

/** Month-grid calendar events with loading/error and manual refetch. */
export function useCalendarEvents(visibleDate = new Date(), filters = {}) {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);
  const monthKey = `${visibleDate.getFullYear()}-${visibleDate.getMonth()}`;
  const filtersKey = JSON.stringify(filters);
  const dateRef = useRef(visibleDate);
  dateRef.current = visibleDate;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    eventsCalendarService
      .fetchCalendarEvents(dateRef.current, JSON.parse(filtersKey))
      .then((events) => {
        if (!cancelled) setData(events);
      })
      .catch((err) => {
        if (!cancelled) {
          setData([]);
          setError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [monthKey, filtersKey, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, refetch };
}
