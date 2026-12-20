export function formatRevenue(amount: number, currency = 'NGN'): string {
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency }).format(amount);
}
export function formatConversionRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}
export function getTrendIndicator(current: number, previous: number): 'up' | 'down' | 'flat' {
  if (current > previous) return 'up';
  if (current < previous) return 'down';
  return 'flat';
}
