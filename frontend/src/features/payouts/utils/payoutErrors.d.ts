export declare function payoutErrorMessage(err: unknown, fallback?: string): string;
export declare function withTransientRetry<T>(
  fn: () => Promise<T>,
  options?: { delays?: number[]; sleep?: (ms: number) => Promise<void> },
): Promise<T>;
