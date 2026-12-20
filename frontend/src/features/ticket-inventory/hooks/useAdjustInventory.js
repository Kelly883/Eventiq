import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

/**
 * PATCH .../inventory/adjust wrapper (step 224). On success it
 * invalidates the TanStack inventory query for this event so summary
 * and table refetch from the server — local state is never patched
 * with a guessed quantity. Throws on failure, state unchanged.
 */
export const useAdjustInventory = (eventId) => {
  // Optional: standalone renders (tests, embeds) may have no
  // QueryClientProvider; the dashboard page still refetches manually.
  let queryClient = null;
  try { queryClient = useQueryClient(); } catch { queryClient = null; }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const adjust = useCallback(async (payload) => {
    setLoading(true);
    setError(null);
    try {
      const result = await inventoryService.adjustInventory(eventId, payload);
      await queryClient?.invalidateQueries({ queryKey: ['inventory', eventId] });
      return result;
    } catch (err) {
      setError(inventoryErrorMessage(err, 'Failed to adjust inventory'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, [eventId, queryClient]);
  return { adjust, loading, error };
};
