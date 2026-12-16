// Runtime refund status constants. Values mirror the backend
// RefundStatusEnum (pending/approved/rejected/processing/completed/
// failed). There is no 'appealed' status: an appealed request returns
// to 'pending' with a RefundAppeal row.
export const REFUND_STATUSES = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

export const REFUND_STATUS_LABELS = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  processing: 'Processing',
  completed: 'Completed',
  failed: 'Failed',
};
