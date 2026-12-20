import { useCallback, useState } from 'react';
import { eventService } from '../services/eventService.js';

/**
 * Create an organizer event (POST /organizer/events).
 * `create` resolves to the response body and rethrows on failure after
 * recording `error`, so callers never mistake a failed create for success.
 */
export const useCreateEvent = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const create = useCallback(async (payload) => {
    setLoading(true);
    setError(null);
    try {
      return await eventService.create(payload);
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to create event'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return { create, loading, error };
};
