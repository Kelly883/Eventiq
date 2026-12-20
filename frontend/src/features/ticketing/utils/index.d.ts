export declare function validateSalesWindowDates(start?: string | Date | null, end?: string | Date | null): { valid: boolean; errors: string[] };
export declare function isEarlyBirdActive(tier: object, now?: Date): boolean;
export declare function getEffectivePrice(tier: object, now?: Date): number;
export declare function isAvailable(tier: object, now?: Date): boolean;
export declare function getRemainingQuantity(tier: { quantity?: number | null; sold_count?: number | null }): number;
export declare function formatPrice(price: number, currency?: string): string;
export declare function compareTiers(a: object, b: object, now?: Date): number;
export declare function sortTiersByPrice<T extends object>(tiers: T[], now?: Date): T[];
