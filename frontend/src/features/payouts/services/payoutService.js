import { api } from '../../../lib/api';

// Backend contract in tree (Features\Payouts\Routes\api.php) — admin
// payouts are "settlements", there is no /admin/payouts* route:
//   GET  /admin/settlements?status&organizer_id&start_date&end_date&page&per_page
//        (+ currency/event_id/search sent when set, for parallel backend)
//   GET  /admin/settlements/summary   {total_settled,total_pending,total_calculated,
//                                      total_approved,total_processing,total_failed,
//                                      total_platform_fee,payout_counts}
//   GET  /admin/settlements/export    {filename,count,data:[PayoutResource],meta}
//   POST /admin/settlements/generate  {period_start?,period_end?,organizer_id?,force?}
//   POST /admin/settlements/{id}/approve|reject|cancel|process|retry
//        reject/cancel accept {notes}; process accepts {gateway?}
// PayoutResource is camelCase; maker-checker / cooling-off / bank fields
// are read defensively (initiatedBy, coolingOffUntil, bankAccountLast4,
// payoutMethodDetails.*) since the parallel backend may add them.

export const safeNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const bankLast4 = (p) => {
  const details = p.payoutMethodDetails ?? p.payout_method_details ?? {};
  const raw = p.bankAccountLast4 ?? p.bank_account_last4 ?? p.accountLast4
    ?? details.bankAccountLast4 ?? details.bank_account_last4 ?? details.account_last4
    ?? details.accountNumber ?? details.account_number ?? details.bank_account_number ?? null;
  if (raw == null || raw === '') return null;
  const digits = String(raw).replace(/\D/g, '');
  return digits ? digits.slice(-4) : String(raw).slice(-4);
};

export const mapPayout = (p) => {
  if (!p) return p;
  const eventIds = p.eventIds ?? p.event_ids ?? p.calculation?.eventIds ?? p.calculation?.event_ids ?? null;
  return {
    ...p,
    amount: safeNumber(p.payoutAmount ?? p.payout_amount ?? p.amount),
    payout_amount: safeNumber(p.payoutAmount ?? p.payout_amount ?? p.amount),
    gross_revenue: p.grossRevenue ?? p.gross_revenue,
    net_revenue: p.netRevenue ?? p.net_revenue,
    currency: p.currency ?? 'NGN',
    payout_method: p.payoutMethod ?? p.payout_method,
    transaction_id: p.paymentGatewayPayoutId ?? p.transaction_id ?? null,
    processed_at: p.completedAt ?? p.processingStartedAt ?? null,
    created_at: p.createdAt ?? p.created_at,
    period_start: p.settlementPeriodStartDate ?? p.period_start,
    period_end: p.settlementPeriodEndDate ?? p.period_end,
    organizer_id: p.organizerId ?? p.organizer_id ?? p.organizer?.id ?? null,
    organizer_name: p.organizer?.displayName ?? p.organizer?.name ?? p.organizer_name ?? null,
    event_id: p.eventId ?? p.event_id ?? (Array.isArray(eventIds) ? eventIds[0] ?? null : null),
    event_ids: Array.isArray(eventIds) ? eventIds : null,
    initiated_by: p.initiatedBy ?? p.initiated_by ?? p.createdBy ?? p.created_by
      ?? p.calculation?.calculatedByUserId ?? null,
    approved_by: p.approvedBy ?? p.approved_by ?? null,
    can_retry: p.canRetry ?? p.can_retry ?? null,
    next_retry_at: p.nextRetryAt ?? p.next_retry_at ?? null,
    cooling_off_until: p.coolingOffUntil ?? p.cooling_off_until ?? p.availableAt ?? p.available_at
      ?? p.eligibleAt ?? p.eligible_at ?? null,
    bank_last4: bankLast4(p),
    bank_name: p.bankName ?? p.bank_name
      ?? (p.payoutMethodDetails ?? p.payout_method_details ?? {}).bankName
      ?? (p.payoutMethodDetails ?? p.payout_method_details ?? {}).bank_name ?? null,
  };
};

/** Normalise admin + organizer summary shapes; never NaN. */
export const mapSummary = (body) => {
  const s = body?.data ?? body ?? {};
  return {
    ...s,
    total_settled: safeNumber(s.total_settled ?? s.totalProcessed ?? s.total_processed),
    total_pending: safeNumber(s.total_pending ?? s.totalPending),
    total_calculated: safeNumber(s.total_calculated ?? s.totalCalculated),
    total_approved: safeNumber(s.total_approved ?? s.totalApproved),
    total_processing: safeNumber(s.total_processing ?? s.totalProcessing),
    total_failed: safeNumber(s.total_failed ?? s.totalFailed),
    total_platform_fee: safeNumber(s.total_platform_fee ?? s.totalPlatformFee),
    total_earned: safeNumber(s.total_earned ?? s.totalEarned ?? s.total_settled ?? s.total_processed),
    total_processed: safeNumber(s.total_processed ?? s.totalProcessed ?? s.total_settled),
    next_payout: safeNumber(s.next_payout?.payoutAmount ?? s.next_payout?.amount ?? s.next_payout),
    payout_counts: s.payout_counts ?? s.payoutCounts ?? {},
    currency: s.currency ?? 'NGN',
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
    data: (Array.isArray(rows) ? rows : []).map(mapPayout),
    meta: body.meta ?? { total: rows.length, current_page: 1, last_page: 1, per_page: rows.length },
  };
};

/** Only send filters with values; translate UI names to backend names. */
export const settlementParams = (filters = {}) => {
  const params = {};
  const put = (key, value) => { if (value !== '' && value != null) params[key] = value; };
  put('status', filters.status);
  put('currency', filters.currency);
  put('event_id', filters.event_id ?? filters.eventId);
  put('organizer_id', filters.organizer_id ?? filters.organizerId);
  put('search', filters.search?.trim?.() ?? filters.search);
  put('start_date', filters.start_date ?? filters.startDate);
  put('end_date', filters.end_date ?? filters.endDate);
  put('page', filters.page);
  put('per_page', filters.per_page ?? filters.perPage);
  return params;
};

const csvCell = (value) => {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const payoutsToCsv = (rows = []) => {
  const header = ['id', 'organizer', 'event_id', 'status', 'currency', 'amount',
    'gross_revenue', 'net_revenue', 'payout_method', 'bank_last4', 'created_at', 'processed_at'];
  const lines = rows.map((raw) => {
    const p = mapPayout(raw);
    return [p.id, p.organizer_name ?? p.organizer_id, p.event_id, p.status, p.currency,
      p.amount, p.gross_revenue, p.net_revenue, p.payout_method, p.bank_last4,
      p.created_at, p.processed_at].map(csvCell).join(',');
  });
  return [header.join(','), ...lines].join('\n');
};

export const payoutService = {
  // Organizer endpoints
  getOrganizerPayouts: async (filters = {}) => {
    const response = await api.get('/organizer/payouts/list', { params: settlementParams(filters) });
    return unwrapList(response);
  },

  getOrganizerPayoutSummary: async () => mapSummary((await api.get('/organizer/payouts/summary')).data),

  getPayoutDetails: async (payoutId) => {
    const response = await api.get(`/organizer/payouts/${encodeURIComponent(payoutId)}`);
    return mapPayout(response.data?.data ?? response.data);
  },

  getPayoutCalculation: async (payoutId) => {
    const response = await api.get(`/organizer/payouts/${encodeURIComponent(payoutId)}/calculation`);
    return response.data?.data ?? response.data;
  },

  // Admin endpoints (/admin/settlements*)
  getAdminSettlements: async (filters = {}) => {
    const response = await api.get('/admin/settlements', { params: settlementParams(filters) });
    return unwrapList(response);
  },

  getAdminSettlementSummary: async () => mapSummary((await api.get('/admin/settlements/summary')).data),

  approvePayout: async (payoutId) => {
    const response = await api.post(`/admin/settlements/${encodeURIComponent(payoutId)}/approve`);
    return mapPayout(response.data?.data ?? response.data);
  },

  rejectPayout: async (payoutId, notes) => {
    const response = await api.post(`/admin/settlements/${encodeURIComponent(payoutId)}/reject`, { notes });
    return mapPayout(response.data?.data ?? response.data);
  },

  processPayout: async (payoutId, gateway) => {
    const payload = gateway ? { gateway } : {};
    const response = await api.post(`/admin/settlements/${encodeURIComponent(payoutId)}/process`, payload);
    return mapPayout(response.data?.data ?? response.data);
  },

  retryPayout: async (payoutId) => {
    const response = await api.post(`/admin/settlements/${encodeURIComponent(payoutId)}/retry`);
    return response.data;
  },

  cancelPayout: async (payoutId, notes) => {
    const response = await api.post(`/admin/settlements/${encodeURIComponent(payoutId)}/cancel`, { notes });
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
    const response = await api.put(`/admin/settlement-policies/${encodeURIComponent(policyId)}`, data);
    return mapPolicy(response.data?.data ?? response.data);
  },

  /**
   * Export endpoint returns JSON rows, not a file — build the CSV here
   * and trigger the download. Returns {filename, count, csv} for tests.
   */
  exportPayouts: async (filters = {}) => {
    const response = await api.get('/admin/settlements/export', {
      params: settlementParams({ per_page: 500, ...filters }),
    });
    const body = response.data ?? {};
    const isCsvText = typeof body === 'string';
    const rows = isCsvText ? [] : (Array.isArray(body) ? body : body.data ?? []);
    const csv = isCsvText ? body : payoutsToCsv(rows);
    const filename = (!isCsvText && body.filename) || 'payouts_export.csv';
    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    }
    return { filename, count: isCsvText ? null : (body.count ?? rows.length), csv };
  },
};
