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
    refunds_deducted: p.refundsDeducted ?? p.refunds_deducted,
    platform_commission_amount: p.platformCommissionAmount ?? p.platform_commission_amount,
    platform_commission_percentage: p.platformCommissionPercentage ?? p.platform_commission_percentage,
    processing_fee_amount: p.processingFeeAmount ?? p.processing_fee_amount,
    failure_reason: p.failureReason ?? p.failure_reason ?? null,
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
    last_payout_date: s.last_payout_date ?? s.lastPayoutDate ?? null,
    next_payout_date: s.next_payout_date ?? s.nextPayoutDate ?? null,
    platform_fee_24h: safeNumber(s.platform_fee_24h ?? s.platformFee24h),
    settlement_success_rate: s.settlement_success_rate ?? s.settlementSuccessRate ?? null,
    avg_processing_hours: s.avg_processing_hours ?? s.avgProcessingHours ?? null,
    currency: s.currency ?? 'NGN',
    // Per-currency totals (never summed across currencies) and the
    // organizer verification block, when the backend sends them.
    currencies: s.currencies ?? [s.currency ?? 'NGN'],
    byCurrency: Object.fromEntries(
      Object.entries(s.byCurrency ?? s.by_currency ?? {}).map(([code, entry]) => [
        code,
        { ...entry, currency: entry?.currency ?? code,
          total_owed: safeNumber(entry?.total_owed),
          total_pending: safeNumber(entry?.total_pending),
          total_earned: safeNumber(entry?.total_earned),
          total_processed: safeNumber(entry?.total_processed),
          total_settled: safeNumber(entry?.total_settled ?? entry?.total_processed),
          total_platform_fee: safeNumber(entry?.total_platform_fee) },
      ]),
    ),
    verification: s.verification ?? null,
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
  // Multi-status wins; single status kept for older callers.
  if (Array.isArray(filters.statuses) && filters.statuses.length > 1) params.statuses = filters.statuses;
  else put('status', filters.status ?? filters.statuses?.[0]);
  put('currency', filters.currency);
  put('event_id', filters.event_id ?? filters.eventId);
  put('organizer_id', filters.organizer_id ?? filters.organizerId);
  put('search', filters.search?.trim?.() ?? filters.search);
  put('min_revenue', filters.min_revenue ?? filters.minRevenue);
  put('max_revenue', filters.max_revenue ?? filters.maxRevenue);
  put('start_date', filters.start_date ?? filters.startDate);
  put('end_date', filters.end_date ?? filters.endDate);
  // Step 237 server sort: organizer whitelist is camelCase
  // (createdAt/payoutAmount/grossRevenue/status, sort_dir), admin is
  // snake_case (sort_order); send both direction spellings, each
  // endpoint validates its own.
  put('sort_by', filters.sort_by ?? filters.sortBy);
  put('sort_order', filters.sort_order ?? filters.sortOrder ?? filters.sort_dir);
  put('sort_dir', filters.sort_dir ?? filters.sortOrder ?? filters.sort_order);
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

/** Minimal valid single/multi-page text PDF (no dependency). */
export const payoutsToPdf = (rows = [], title = 'Payout history') => {
  const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[^\x20-\x7E]/g, '?');
  const lines = [title, `Generated ${new Date().toISOString().slice(0, 10)} · ${rows.length} payouts`, ''];
  for (const raw of rows) {
    const p = mapPayout(raw);
    lines.push(`#${p.id}  ${p.organizer_name ?? p.organizer_id ?? ''}  ${p.status ?? ''}  ${p.currency} ${Number(p.amount || 0).toFixed(2)}  ${String(p.created_at ?? '').slice(0, 10)}`);
  }
  const perPage = 45;
  const pages = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  if (!pages.length) pages.push([]);
  let objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const fontId = 3;
  const pageIds = pages.map((_, i) => 4 + i * 2);
  const contentIds = pages.map((_, i) => 5 + i * 2);
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((pageLines, i) => {
    objects[pageIds[i] - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentIds[i]} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    const stream = ['BT /F1 11 Tf 40 800 Td 14 TL', ...pageLines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
    objects[contentIds[i] - 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets[i] = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((off) => { pdf += `${String(off).padStart(10, '0')} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
};

const downloadBlob = (content, type, filename) => {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return;
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(url);
};

export const payoutService = {
  // Organizer endpoints
  getOrganizerPayouts: async (filters = {}) => {
    const response = await api.get('/organizer/payouts/list', { params: settlementParams(filters) });
    return unwrapList(response);
  },

  getOrganizerPayoutSummary: async (currency) => mapSummary(
    (await api.get('/organizer/payouts/summary', currency ? { params: { currency } } : undefined)).data),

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

  getAdminSettlementSummary: async (currency) => mapSummary(
    (await api.get('/admin/settlements/summary', currency ? { params: { currency } } : undefined)).data),

  // PRD 265 deep link: fetch one settlement by id (admin-only;
  // backend 404s unknown ids).
  getAdminSettlement: async (settlementId) => {
    const response = await api.get(`/admin/settlements/${encodeURIComponent(settlementId)}`);
    return mapPayout(response.data?.data ?? response.data);
  },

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

  // PRD 210: organizer retries their own failed payout (server
  // enforces ownership + canRetry; job claim prevents double-pay).
  retryOrganizerPayout: async (payoutId) => {
    const response = await api.post(`/organizer/payouts/${encodeURIComponent(payoutId)}/retry`);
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
  exportPayouts: async (filters = {}, { format = 'csv', filename: wanted, payouts: givenRows } = {}) => {
    let rows = givenRows;
    let serverFilename = null;
    let serverCsv = null;
    let count = null;
    if (!rows) {
      const response = await api.get('/admin/settlements/export', {
        params: settlementParams({ per_page: 500, ...filters }),
      });
      const body = response.data ?? {};
      if (typeof body === 'string') { serverCsv = body; rows = []; }
      else {
        rows = Array.isArray(body) ? body : body.data ?? [];
        serverFilename = body.filename ?? null;
        serverCsv = body.csv ?? null;
        count = body.count ?? rows.length;
      }
    } else count = rows.length;
    const base = (wanted || serverFilename || 'payouts_export').replace(/\.(csv|pdf)$/i, '');
    if (format === 'pdf') {
      const pdf = payoutsToPdf(rows);
      const filename = `${base}.pdf`;
      downloadBlob(pdf, 'application/pdf', filename);
      return { filename, count, pdf };
    }
    const csv = serverCsv ?? payoutsToCsv(rows);
    const filename = `${base}.csv`;
    downloadBlob(csv, 'text/csv;charset=utf-8', filename);
    return { filename, count, csv };
  },
};
