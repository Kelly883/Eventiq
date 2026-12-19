import { useCallback, useEffect, useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

/** Loads summary + detailed inventory for an event; refetch() re-runs both. */
export const useInventoryData = (eventId) => {
  const [summary, setSummary] = useState(null);
  const [tiers, setTiers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null);

  const refetch = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    setError(null);
    try {
      const [summaryData, inventoryData] = await Promise.all([
        inventoryService.getSummary(eventId),
        inventoryService.getInventory(eventId),
      ]);
      setSummary(summaryData);
      setTiers(inventoryData?.tiers ?? []);
      setStatus(null);
    } catch (err) {
      setStatus(err?.response?.status ?? null);
      setError(inventoryErrorMessage(err, 'Failed to load inventory'));
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => { void refetch(); }, [refetch]);

  return { summary, tiers, inventory: tiers, loading, error, status, refetch };
};
