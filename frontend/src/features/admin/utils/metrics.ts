/** Human label for the metrics API period codes (24h | 7d | 30d | all_time). */
export function periodLabel(period: string | undefined): string {
  switch (period) {
    case '24h':
      return 'last 24 hours';
    case '7d':
      return 'last 7 days';
    case '30d':
      return 'last 30 days';
    case 'all_time':
      return 'all time';
    default:
      return period ?? 'selected period';
  }
}

/** Format a decimal-string amount with its currency, e.g. NGN 1,500.00. */
export function formatMoney(amount: string | number | null | undefined, currency = 'NGN'): string {
  const value = Number(amount);
  if (amount === null || amount === undefined || Number.isNaN(value)) return '—';
  return `${currency} ${value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
