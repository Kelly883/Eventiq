import React from 'react';

export type DeliveryStatus = 'pending' | 'queued' | 'sent' | 'delivered' | 'failed' | 'viewed' | 'opened' | 'bounced' | 'unknown' | (string & {});
interface DeliveryStatusBadgeProps {
  status?: DeliveryStatus | null;
  size?: 'sm' | 'md' | 'lg';
  label?: string;
  loading?: boolean;
  className?: string;
}
const STYLES: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 border-amber-200',
  queued: 'bg-amber-100 text-amber-800 border-amber-200',
  sent: 'bg-green-100 text-green-800 border-green-200',
  delivered: 'bg-green-100 text-green-800 border-green-200',
  failed: 'bg-red-100 text-red-800 border-red-200',
  viewed: 'bg-blue-100 text-blue-800 border-blue-200',
  opened: 'bg-blue-100 text-blue-800 border-blue-200',
  bounced: 'bg-orange-100 text-orange-800 border-orange-200',
  unknown: 'bg-slate-100 text-slate-600 border-slate-200',
};
const LABELS: Record<string, string> = {
  pending: 'Pending', queued: 'Queued', sent: 'Sent', delivered: 'Delivered',
  failed: 'Failed', viewed: 'Viewed', opened: 'Opened', bounced: 'Bounced', unknown: 'Unknown',
};

/** Color-coded delivery status badge (static classes so Tailwind emits them). */
export const DeliveryStatusBadge: React.FC<DeliveryStatusBadgeProps> = ({ status, size = 'md', label, loading = false, className = '' }) => {
  if (loading) return <span role="status" aria-label="Loading delivery status" className="inline-block h-6 w-16 animate-pulse rounded-full bg-slate-200" />;
  const key = String(status || 'unknown').toLowerCase();
  const sizeClass = size === 'sm' ? 'px-2 py-0.5 text-xs' : size === 'lg' ? 'px-4 py-1 text-sm' : 'px-3 py-0.5 text-sm';
  return (
    <span className={`inline-flex items-center rounded-full border font-medium ${sizeClass} ${STYLES[key] || STYLES.unknown} ${className}`}>
      {label || LABELS[key] || key.replace(/_/g, ' ')}
    </span>
  );
};
export default DeliveryStatusBadge;
