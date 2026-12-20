export declare function calculatePlatformFee(amount: unknown, percentage: unknown): number;
export declare function calculateOrganizerShare(amount: unknown, platformFee: unknown): number;
export declare function calculateNetAmount(gross: unknown, fees?: unknown, taxes?: unknown): number;
export declare function sumPayoutsByStatus(payouts: unknown, status: string): number;
