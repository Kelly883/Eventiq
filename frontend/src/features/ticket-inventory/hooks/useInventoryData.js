import { useQuery } from '@tanstack/react-query';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

/** Summary + detailed inventory via TanStack Query (30s stale: near-real-time). */
export const useInventoryData = (eventId) => {
  const query = useQuery({
    queryKey: ['inventory', eventId],
    enabled: Boolean(eventId),
    staleTime: 30 * 1000,
    queryFn: async () => {
      const [summary, inventoryData] = await Promise.all([
        inventoryService.getSummary(eventId),
        inventoryService.getInventory(eventId),
      ]);
      return { summary, tiers: inventoryData?.tiers ?? [] };
    },
  });
  return {
    summary: query.data?.summary ?? null,
    tiers: query.data?.tiers ?? [],
    inventory: query.data?.tiers ?? [],
    loading: query.isLoading,
    error: query.error ? inventoryErrorMessage(query.error, 'Failed to load inventory') : null,
    status: query.error?.response?.status ?? null,
    refetch: query.refetch,
  };
};
