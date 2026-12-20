export declare function formatCurrency(
  amount: number,
  currency?: string,
  locale?: string,
): string;

export interface DashboardTrend {
  direction: 'up' | 'down' | 'flat';
  percentageChange: number;
  delta: number;
}

export declare function calculateTrend(
  current: number,
  previous: number,
): DashboardTrend;

export declare function formatTimestamp(
  timestamp: string | number | Date | null | undefined,
  now?: Date,
): string;
