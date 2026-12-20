import React from 'react';

export interface VelocityMetricsData {
  ordersIn24h?: number | null; orders_24h?: number | null;
  totalSpendIn24h?: number | null; total_spend_24h?: number | null;
  averageOrderValue?: number | null; average_order_value?: number | null;
  ordersInLastHour?: number | null; orders_1h?: number | null; orders_in_last_hour?: number | null;
  [key: string]: unknown;
}
export interface PaymentMethodVelocityData {
  usersOnSameCard?: number | null; users_on_same_card?: number | null; distinct_users?: number | null;
  totalSpendOnCard?: number | null; total_spend_on_card?: number | null; total_spend?: number | null;
  [key: string]: unknown;
}

const pick = (obj: Record<string, unknown> | null | undefined, keys: string[]) => {
  for (const k of keys) if (obj?.[k] != null) return obj[k] as number;
  return null;
};
const money = (v: number | null, currency?: string) =>
  v == null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'NGN' }).format(v);

/** Velocity metrics (snake_case backend or camelCase), honest empty state. */
export function VelocityMetricsPanel({ velocityMetrics, paymentMethodVelocity, currency }: {
  velocityMetrics?: VelocityMetricsData | null;
  paymentMethodVelocity?: PaymentMethodVelocityData | null;
  currency?: string;
}) {
  const rows: Array<[string, string]> = [
    ['Orders in 24h', String(pick(velocityMetrics, ['ordersIn24h', 'orders_24h']) ?? '—')],
    ['Total spend in 24h', money(pick(velocityMetrics, ['totalSpendIn24h', 'total_spend_24h']), currency)],
    ['Average order value', money(pick(velocityMetrics, ['averageOrderValue', 'average_order_value']), currency)],
    ['Orders in last hour', String(pick(velocityMetrics, ['ordersInLastHour', 'orders_1h', 'orders_in_last_hour']) ?? '—')],
  ];
  const pmUsers = pick(paymentMethodVelocity, ['usersOnSameCard', 'users_on_same_card', 'distinct_users']);
  const pmSpend = pick(paymentMethodVelocity, ['totalSpendOnCard', 'total_spend_on_card', 'total_spend']);
  if (!velocityMetrics && pmUsers == null && pmSpend == null) {
    return <p className="text-sm text-slate-500">No velocity metrics recorded.</p>;
  }
  return (
    <div aria-label="Velocity metrics">
      <dl className="grid grid-cols-2 gap-3">
        {rows.map(([label, value]) => (
          <div key={label} className="rounded-lg bg-slate-50 p-3">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
            <dd className="mt-0.5 text-sm font-semibold text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      {(pmUsers != null || pmSpend != null) && (
        <p className="mt-3 text-sm text-slate-600">
          Payment method velocity: {pmUsers != null ? `${pmUsers} user${pmUsers === 1 ? '' : 's'} on same card` : ''}
          {pmUsers != null && pmSpend != null ? ' · ' : ''}
          {pmSpend != null ? `${money(pmSpend, currency)} total spend on card` : ''}
        </p>
      )}
    </div>
  );
}
export default VelocityMetricsPanel;
