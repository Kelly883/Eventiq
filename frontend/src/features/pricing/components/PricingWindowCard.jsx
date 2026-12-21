import React from 'react';
import {
  formatDateRange,
  formatPrice,
  windowStatus,
  windowTierName,
} from '../utils';

const STATUS_STYLES = {
  live: 'bg-[#4ECDC4]/10 border-[#4ECDC4]/30 text-[#1F7A72]',
  scheduled: 'bg-[#FFDA6B]/20 border-[#FFDA6B]/50 text-[#7A5C00]',
  ended: 'bg-white border-[#E3E4E6] text-[#999999]',
  inactive: 'bg-white border-[#E3E4E6] text-[#999999]',
  sold_out: 'bg-[#FF6B6B]/10 border-[#FF6B6B]/30 text-[#D94545]',
  deleted: 'bg-white border-[#E3E4E6] text-[#B3B3B3] line-through',
  unknown: 'bg-white border-[#E3E4E6] text-[#999999]',
};

/**
 * One pricing window with edit / deactivate / reactivate / delete /
 * restore actions. Status derives from is_active + is_currently_active.
 */
const PricingWindowCard = ({
  window: win,
  tiers = [],
  busy = false,
  onEdit,
  onToggleActive,
  onDelete,
  onRestore,
  loading = false,
}) => {
  if (loading) return <div role="status" aria-label="Loading pricing window" className="border border-[#E3E4E6] rounded-lg p-4 bg-[#F7F8FA] animate-pulse h-20" />;
  const status = windowStatus(win);
  const deleted = !!win.deleted_at;
  const actionClass =
    'text-xs font-medium border border-[#E3E4E6] bg-white px-2 py-1 rounded hover:bg-[#F7F8FA] disabled:opacity-50';

  return (
    <div className="border border-[#E3E4E6] rounded-lg p-4 bg-[#F7F8FA] flex flex-col sm:flex-row sm:justify-between sm:items-start gap-4">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-[#333333] break-words">
          {win.window_name || `Window #${win.id}`}
        </p>
        <p className="text-xs text-[#999999] mt-1">
          {windowTierName(win, tiers)} • {formatDateRange(win.start_date_time, win.end_date_time)}
        </p>
        <p className="text-xs text-[#999999] mt-1">
          Price: {formatPrice(win.price)}
          {win.quantity_limit != null
            ? ` • Sold: ${win.quantity_sold ?? 0} / ${win.quantity_limit} • Available: ${Math.max(0, win.quantity_limit - (win.quantity_sold ?? 0))}`
            : ` • Sold: ${win.quantity_sold ?? 0}`}
          {win.priority != null ? ` • Priority: ${win.priority}` : ''}
        </p>
        <span
          className={`mt-2 inline-flex px-2 py-0.5 rounded text-xs border ${STATUS_STYLES[status.key] || STATUS_STYLES.unknown}`}
        >
          {status.label}
        </span>
      </div>
      <div className="flex flex-wrap sm:justify-end gap-2">
        {deleted ? (
          <button type="button" disabled={busy} onClick={() => onRestore?.(win)} className={actionClass}>
            Restore
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => onEdit?.(win)} className={actionClass}>
              Edit
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onToggleActive?.(win)}
              className={actionClass}
            >
              {win.is_active ? 'Deactivate' : 'Reactivate'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDelete?.(win)}
              className="text-xs font-medium text-[#FF6B6B] hover:text-[#D94545] border border-transparent hover:border-[#FF6B6B]/20 px-2 py-1 rounded disabled:opacity-50"
            >
              Delete
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export default PricingWindowCard;
