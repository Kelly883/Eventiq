import { REFUND_STATUS_LABELS } from '../constants/refundStatuses';

export const formatRefundStatus = (status) =>
  REFUND_STATUS_LABELS[status] ?? (status ? String(status).replace(/_/g, ' ') : 'Unknown');

export const formatRefundReason = (reason) =>
  reason ? String(reason).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—';
