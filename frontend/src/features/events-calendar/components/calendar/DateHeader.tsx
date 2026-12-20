import React from 'react';
import { formatEventDate } from '../../types';

/** Selected-date heading for the day-detail panel: "Fri, Mar 15, 2024 · 3 events". */
const DateHeader = React.forwardRef<HTMLHeadingElement, { date: string; eventCount: number }>(
  ({ date, eventCount }, ref) => (
    <h2 ref={ref} tabIndex={-1} className="flex flex-wrap items-baseline gap-x-3 text-xl font-bold text-slate-900 outline-none">
      <span>Events on {formatEventDate(date)}</span>
      <span className="text-sm font-medium text-slate-500">
        {eventCount} {eventCount === 1 ? 'event' : 'events'}
      </span>
    </h2>
  ),
);
DateHeader.displayName = 'DateHeader';
export default DateHeader;
