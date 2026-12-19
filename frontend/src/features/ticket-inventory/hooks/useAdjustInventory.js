import { useCallback, useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

/** PATCH .../inventory/adjust wrapper with loading/error state. Throws on failure. */
export const useAdjustInventory = (eventId) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const adjust = useCallback(async (payload) => {
    setLoading(true);
    setError(null);
    try {
      return await inventoryService.adjustInventory(eventId, payload);
    } catch (err) {
      setError(inventoryErrorMessage(err, 'Failed to adjust inventory'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, [eventId]);
  return { adjust, loading, error };
};
