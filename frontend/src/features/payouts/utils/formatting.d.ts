export declare function formatCurrency(amount: unknown, currency?: string): string;
export declare function formatStatus(status: unknown): string;
export declare function formatPayoutMethod(method: unknown): string;
export declare function coolingOffMessage(
  payout: Record<string, unknown> | null | undefined,
  now?: Date,
): string | null;
export declare function isCoolingOff(
  payout: Record<string, unknown> | null | undefined,
  now?: Date,
): boolean;
