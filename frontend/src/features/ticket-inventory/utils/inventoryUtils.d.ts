export declare function formatUtilizationPercentage(used: number, total: number): string;
export declare function calculateLowStock(
  inventoryOrAvailable:
    | number
    | { totalAvailable?: number; available?: number; remaining?: number }
    | null
    | undefined,
  threshold?: number,
): boolean;
export declare function formatQuantityDelta(delta: number): string;
