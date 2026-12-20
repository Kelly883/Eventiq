// Display-side estimates only; backend settlement amounts are authoritative.
const money = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const calculatePlatformFee = (amount, percentage) =>
  round2(Math.max(0, money(amount)) * Math.min(100, Math.max(0, money(percentage))) / 100);
export const calculateOrganizerShare = (amount, platformFee) =>
  round2(Math.max(0, money(amount) - Math.max(0, money(platformFee))));
export const calculateNetAmount = (grossAmount, fees = 0, taxes = 0) =>
  round2(money(grossAmount) - Math.max(0, money(fees)) - Math.max(0, money(taxes)));
export const sumPayoutsByStatus = (payouts, status) =>
  round2((Array.isArray(payouts) ? payouts : [])
    .filter((p) => p?.status === status)
    .reduce((sum, p) => sum + money(p.amount ?? p.netAmount ?? p.net_amount), 0));
