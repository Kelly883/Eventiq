import { formatCurrency } from '@/lib/currencyUtils';

/** Amounts arrive as number|string|null depending on the column type. */
export function formatFraudAmount(
  amount: number | string | null | undefined,
  currency: string | null | undefined,
): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const value = Number(amount);
  if (!Number.isFinite(value)) return '—';
  return formatCurrency(value, currency || 'NGN');
}

export function formatFraudDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRiskScore(score: number | string | null | undefined): string {
  if (score === null || score === undefined || score === '') return '—';
  const value = Number(score);
  if (!Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** flagged_rate may be a 0–1 fraction or a 0–100 percentage; show %. */
export function formatFlaggedRate(rate: number | string | null | undefined): string {
  const value = Number(rate ?? 0);
  if (!Number.isFinite(value)) return '0%';
  const percent = value > 0 && value <= 1 ? value * 100 : value;
  return `${percent.toFixed(percent % 1 === 0 ? 0 : 1)}%`;
}
