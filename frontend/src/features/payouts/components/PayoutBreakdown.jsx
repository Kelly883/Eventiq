import React from 'react';
import { coolingOffMessage, formatCurrency } from '../utils';
import PayoutMethodDisplay from './PayoutMethodDisplay';
const pick = (obj, keys) => keys.map((k) => obj?.[k]).find((v) => v != null);
/** Breakdown: gross/tier sales, refunds, commission, fees, tax, net, method. */
const PayoutBreakdown = ({ payout, calculationDetails }) => {
  const d = calculationDetails ?? payout?.calculation ?? {};
  const cur = payout?.currency ?? d.currency ?? 'NGN';
  const money = (v) => (v == null ? '—' : formatCurrency(v, cur));
  const gross = pick(d, ['grossRevenue', 'gross_revenue']) ?? pick(payout, ['grossRevenue', 'gross_revenue']);
  const refunds = pick(d, ['refundsDeducted', 'refunds_deducted']) ?? pick(payout, ['refundsDeducted', 'refunds_deducted']);
  const commission = pick(d, ['platformCommissionAmount', 'platform_commission_amount']) ?? pick(payout, ['platformCommissionAmount', 'platform_commission_amount']);
  const commissionPct = pick(payout, ['platformCommissionPercentage', 'platform_commission_percentage']);
  const fee = pick(d, ['processingFeeAmount', 'processing_fee_amount']) ?? pick(payout, ['processingFeeAmount', 'processing_fee_amount']);
  const tax = pick(d, ['taxWithholdingAmount', 'tax_withholding_amount']) ?? pick(payout, ['taxWithholdingAmount', 'tax_withholding_amount']);
  const taxPct = pick(payout, ['taxWithholdingPercentage', 'tax_withholding_percentage']);
  const net = pick(payout, ['amount', 'payoutAmount', 'payout_amount']) ?? pick(d, ['payoutAmount', 'payout_amount']);
  const tierSales = d.tierSales ?? d.tier_sales ?? d.calculationDetails?.tier_sales ?? null;
  const rows = [
    ['Ticket sales (gross)', money(gross)],
    ['Refunds applied', refunds == null ? '—' : `-${money(refunds)}`],
    [`Commission${commissionPct != null ? ` (${commissionPct}%)` : ''}`, commission == null ? '—' : `-${money(commission)}`],
    ['Processing fee', fee == null ? '—' : `-${money(fee)}`],
    [`Tax withholding${taxPct != null ? ` (${taxPct}%)` : ''}`, tax == null ? '—' : `-${money(tax)}`],
    ['Payout amount', money(net)],
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <dl className="space-y-1 text-sm" aria-label="Payout breakdown">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4"><dt className="text-gray-500">{k}</dt><dd className="min-w-0 break-words text-right font-medium">{v}</dd></div>))}
        {Array.isArray(tierSales) && tierSales.length > 0 && (
          <div className="pt-2"><dt className="text-gray-500">Sales by tier</dt>
            {tierSales.map((t, i) => (
              <dd key={t.tierId ?? t.tier_id ?? i} className="flex justify-between gap-4">
                <span>{t.tierName ?? t.tier_name ?? t.name ?? `Tier ${i + 1}`}{t.quantity != null ? ` × ${t.quantity}` : ''}</span>
                <span className="font-medium">{money(t.amount ?? t.grossAmount ?? t.gross_amount)}</span></dd>))}
          </div>)}
      </dl>
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between gap-4"><dt className="text-gray-500">Payment method</dt>
          <dd className="font-medium"><PayoutMethodDisplay payoutMethod={payout?.payout_method ?? payout?.payoutMethod}
            accountLastFour={payout?.bank_last4 ?? payout?.bankAccountLast4} bankName={payout?.bank_name ?? payout?.bankName} /></dd></div>
        {(payout?.period_start || payout?.settlementPeriodStartDate) && (
          <div className="flex justify-between gap-4"><dt className="text-gray-500">Period</dt>
            <dd className="font-medium">{String(payout.period_start ?? payout.settlementPeriodStartDate).slice(0, 10)} – {String(payout.period_end ?? payout.settlementPeriodEndDate ?? '').slice(0, 10)}</dd></div>)}
        {payout?.transaction_id && <div className="flex justify-between gap-4"><dt className="text-gray-500">Transaction ID</dt><dd className="font-medium break-all">{payout.transaction_id}</dd></div>}
        {payout?.processed_at && <div className="flex justify-between gap-4"><dt className="text-gray-500">Processed</dt><dd className="font-medium">{new Date(payout.processed_at).toLocaleString()}</dd></div>}
        {coolingOffMessage(payout) && <p className="text-amber-700">{coolingOffMessage(payout)}</p>}
      </dl>
    </div>);
};
export default PayoutBreakdown;
