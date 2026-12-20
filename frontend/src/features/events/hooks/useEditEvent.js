import { useCallback, useState } from 'react';
import { eventService } from '../services/eventService.js';

/**
 * Edit an organizer event (PATCH /organizer/events/{id}).
 * `edit` resolves to the response body and rethrows on failure after
 * recording `error`, so callers never mistake a failed edit for success.
 */
export const useEditEvent = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const edit = useCallback(async (eventId, payload) => {
    setLoading(true);
    setError(null);
    try {
      return await eventService.update(eventId, payload);
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to update event'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return { edit, loading, error };
};
