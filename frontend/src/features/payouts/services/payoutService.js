import { api } from '../../../lib/api';

// Real payout/settlement API (Features\Payouts). Responses are
// mapped to the snake_case shape the existing pages/components use.

const mapPayout = (p) => {
  if (!p) return p;
  return {
    ...p,
    amount: p.payoutAmount ?? p.amount ?? 0,
    payout_amount: p.payoutAmount ?? p.payout_amount ?? 0,
    gross_revenue: p.grossRevenue,
    net_revenue: p.netRevenue,
    currency: p.currency ?? 'NGN',
    payout_method: p.payoutMethod ?? p.payout_method,
    transaction_id: p.paymentGatewayPayoutId ?? p.transaction_id ?? null,
    processed_at: p.completedAt ?? p.processingStartedAt ?? null,
    created_at: p.createdAt ?? p.created_at,
    period_start: p.settlementPeriodStartDate,
    period_end: p.settlementPeriodEndDate,
  };
};

const mapPolicy = (p) => {
  if (!p) return p;
  return {
    ...p,
    platform_fee_percentage: p.platformCommissionPercentage,
    minimum_payout_amount: p.minimumPayoutThreshold,
    payout_frequency: p.payoutFrequency,
    payment_methods: p.allowedPayoutMethods,
    is_active: p.isActive,
  };
};

const unwrapList = (response) => {
  const body = response?.data ?? {};
  const rows = Array.isArray(body) ? body : body.data ?? [];
  return {
    data: rows.map(mapPayout),
    meta: body.meta ?? { total: rows.length, page: 1, perPage: rows.length },
  };
};

export const payoutService = {
  // Organizer endpoints
  getOrganizerPayouts: async (filters = {}) => {
    const response = await api.get('/organizer/payouts/list', { params: filters });
    return unwrapList(response);
  },

  getOrganizerPayoutSummary: async () => {
    const response = await api.get('/organizer/payouts/summary');
    return response.data;
  },

  getPayoutDetails: async (payoutId) => {
    const response = await api.get(`/organizer/payouts/${payoutId}`);
    return mapPayout(response.data?.data ?? response.data);
  },

  getPayoutCalculation: async (payoutId) => {
    const response = await api.get(`/organizer/payouts/${payoutId}/calculation`);
    return response.data?.data ?? response.data;
  },

  // Admin endpoints
  getAdminSettlements: async (filters = {}) => {
    const response = await api.get('/admin/settlements', { params: filters });
    return unwrapList(response);
  },

  getAdminSettlementSummary: async () => {
    const response = await api.get('/admin/settlements/summary');
    return response.data;
  },

  approvePayout: async (payoutId) => {
    const response = await api.post(`/admin/settlements/${payoutId}/approve`);
    return mapPayout(response.data?.data ?? response.data);
  },

  processPayout: async (payoutId, gateway) => {
    const response = await api.post(`/admin/settlements/${payoutId}/process`, { gateway });
    return mapPayout(response.data?.data ?? response.data);
  },

  retryPayout: async (payoutId) => {
    const response = await api.post(`/admin/settlements/${payoutId}/retry`);
    return response.data;
  },

  cancelPayout: async (payoutId, notes) => {
    const response = await api.post(`/admin/settlements/${payoutId}/cancel`, { notes });
    return mapPayout(response.data?.data ?? response.data);
  },

  generateSettlements: async (payload = {}) => {
    const response = await api.post('/admin/settlements/generate', payload);
    return response.data;
  },

  getSettlementPolicies: async () => {
    const response = await api.get('/admin/settlement-policies');
    const rows = response.data?.data ?? response.data ?? [];
    return (Array.isArray(rows) ? rows : []).map(mapPolicy);
  },

  createSettlementPolicy: async (data) => {
    const response = await api.post('/admin/settlement-policies', data);
    return mapPolicy(response.data?.data ?? response.data);
  },

  updateSettlementPolicy: async (policyId, data) => {
    const response = await api.put(`/admin/settlement-policies/${policyId}`, data);
    return mapPolicy(response.data?.data ?? response.data);
  },

  exportPayouts: async (filters = {}) => {
    const response = await api.get('/admin/settlements/export', { params: filters });
    return response.data;
  },
};
