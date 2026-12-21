import React from 'react';
import { formatDateRange, formatPrice } from '../utils';
import { useTimelineData } from '../hooks/usePricingForm';

const COLORS = { live: '#1F7A72', scheduled: '#2B6CB0', ended: '#999999', inactive: '#B3B3B3', sold_out: '#D94545', deleted: '#D1D2D4', unknown: '#999999' };

/**
 * Horizontal timeline of pricing windows relative to the event date.
 * Blocks are positioned by date, colour-coded by status, and focusable
 * (keyboard users get the same details hover shows via title/aria-label).
 */
const TimelineVisualization = ({ windows = [], eventDate, loading = false, error = null, now = new Date() }) => {
  const { items, min, max, eventPct } = useTimelineData(windows, eventDate, now);
  if (loading) return <div role="status" aria-label="Loading pricing timeline">Loading timeline…</div>;
  if (error) return <div role="alert">{typeof error === 'string' ? error : 'Could not load timeline.'}</div>;
  if (!items.length) return <p className="text-xs text-[#999999]">No pricing windows to plot yet.</p>;
  return (
    <div className="timeline-visualization" role="group" aria-label="Pricing window timeline">
      <div className="relative h-16 rounded-lg border border-[#E3E4E6] bg-[#F7F8FA]">
        {items.map(({ window: win, status, leftPct: left, widthPct: width }, i) => {
          const label = `${win.window_name || `Window #${win.id}`}: ${formatDateRange(win.start_date_time, win.end_date_time)}, ${formatPrice(win.price)}, ${status.label}`;
          return (
            <button key={win.id} type="button" title={label} aria-label={label}
              className="absolute h-6 rounded text-[10px] text-white overflow-hidden focus:outline-none focus:ring-2 focus:ring-[#333333]"
              style={{ left: `${left}%`, width: `${width}%`, top: `${6 + (i % 2) * 28}px`, backgroundColor: COLORS[status.key] || COLORS.unknown }} />
          );
        })}
        {eventPct != null && (
          <div aria-hidden="true" title="Event date"
            className="absolute top-0 bottom-0 w-0.5 bg-[#FF6B6B]"
            style={{ left: `${eventPct}%` }} />
        )}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-[#999999]">
        <span>{new Date(min).toLocaleDateString()}</span>
        {eventPct != null && eventDate && <span>Event: {new Date(eventDate).toLocaleDateString()}</span>}
        <span>{new Date(max).toLocaleDateString()}</span>
      </div>
    </div>
  );
};
export default TimelineVisualization;
