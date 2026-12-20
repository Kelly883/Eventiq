export declare function resendErrorMessage(err: unknown): string;
export declare function deliveryLoadErrorMessage(err: unknown, context?: string): string;
export declare function deliverySettingsErrorMessage(
  err: unknown,
  fallback?: string,
): string | null;
