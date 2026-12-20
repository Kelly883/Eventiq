import React from 'react';
export interface AvailabilityBadgeProps { ticketsAvailable: number | null; ticketsTotal: number; }
/** Green >20%, amber 5-20%, red <5% (still bookable) or sold out at 0. */
const AvailabilityBadge = ({ ticketsAvailable, ticketsTotal }: AvailabilityBadgeProps) => {
  if (!Number.isFinite(ticketsTotal) || ticketsTotal <= 0) return null;
  const available = ticketsAvailable == null ? ticketsTotal : ticketsAvailable;
  if (available <= 0) return <span className="availability-badge availability-badge--red" role="status">Sold Out</span>;
  const pct = (available / ticketsTotal) * 100;
  const tone = pct > 20 ? 'green' : pct >= 5 ? 'amber' : 'red';
  const label = `${available} ticket${available === 1 ? '' : 's'} left${pct <= 20 ? ' - limited' : ''}`;
  return <span className={`availability-badge availability-badge--${tone}`} role="status" aria-label={label}>{label}</span>;
};
export default AvailabilityBadge;
