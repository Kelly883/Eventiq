import { useCallback, useEffect, useRef, useState } from 'react';
import { eventService } from '../services/eventService.js';
import { extractRows, parsePaginationMeta } from '../utils/publicEvent.js';

/**
 * Organizer event list (GET /organizer/events). Public discovery browsing
 * uses useEvents/useEvent from useEvents.ts instead.
 */
export const useEventList = (params = {}) => {
  const [events, setEvents] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const paramsKey = JSON.stringify(params);
  const requestRef = useRef(0);

  const refetch = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const payload = await eventService.getList(JSON.parse(paramsKey));
      if (requestRef.current !== requestId) return null;
      const rows = extractRows(payload);
      setEvents(rows);
      setMeta(parsePaginationMeta(payload, rows.length));
      return rows;
    } catch (err) {
      if (requestRef.current !== requestId) return null;
      setEvents([]);
      setMeta(null);
      setError(err instanceof Error ? err : new Error('Failed to load events'));
      return null;
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [paramsKey]);

  useEffect(() => {
    refetch();
    return () => {
      requestRef.current += 1;
    };
  }, [refetch]);

  return { events, meta, loading, error, refetch };
};
