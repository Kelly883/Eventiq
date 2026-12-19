import { useCallback, useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';
import { downloadBlobResponse, datedFilename } from '../../admin/utils/csv';

/** Downloads the server CSV export; returns { ok, json? } like downloadBlobResponse. */
export const useInventoryExport = (eventId) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const exportInventory = useCallback(async (options = {}) => {
    setLoading(true);
    setError(null);
    try {
      const response = await inventoryService.exportInventory(eventId, options);
      return await downloadBlobResponse(response, datedFilename(`inventory-${eventId}`));
    } catch (err) {
      setError(inventoryErrorMessage(err, 'Could not export inventory'));
      throw err;
    } finally {
      setLoading(false);
    }
  }, [eventId]);
  return { export: exportInventory, exportInventory, loading, error };
};
