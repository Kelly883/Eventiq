import React from 'react';
import { Link } from 'react-router-dom';

const svg = (paths) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{paths}</svg>
);

// Six core PRD tiles (2x3) + approvals/roles shortcuts the console also needs.
const TILES = [
  { id: 'users', label: 'User Management', to: '/admin/users', chip: 'bg-indigo-100 text-indigo-600', description: 'Accounts, roles and suspensions',
    icon: svg(<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>) },
  { id: 'events', label: 'Event Moderation', to: '/admin/events', chip: 'bg-violet-100 text-violet-600', description: 'Review and moderate events',
    icon: svg(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>) },
  { id: 'payments', label: 'Payment Reconciliation', to: '/admin/payments', chip: 'bg-emerald-100 text-emerald-600', description: 'Payments and settlements',
    icon: svg(<><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>) },
  { id: 'disputes', label: 'Dispute Resolution', to: '/admin/refunds/dashboard', chip: 'bg-amber-100 text-amber-600', description: 'Refunds and disputes',
    icon: svg(<><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></>) },
  { id: 'settings', label: 'System Configuration', to: '/admin/settings', chip: 'bg-slate-200 text-slate-600', description: 'Platform settings and templates',
    icon: svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></>) },
  { id: 'reports', label: 'Reports', to: '/admin/compliance/audit-logs', chip: 'bg-sky-100 text-sky-600', description: 'Audit logs and compliance reports',
    icon: svg(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" /></>) },
  { id: 'approvals', label: 'Pending approvals', to: '/admin/approvals', chip: 'bg-emerald-100 text-emerald-600', description: 'Second-admin approvals',
    icon: svg(<><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>) },
  { id: 'roles', label: 'Roles', to: '/admin/roles', chip: 'bg-rose-100 text-rose-600', description: 'Admin roles and permissions',
    icon: svg(<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />) },
];
export const NavigationTiles = ({ onTileClick, tiles = TILES }) => (
  <nav aria-label="Admin sections" className="grid grid-cols-2 gap-3 md:grid-cols-4">
    {tiles.map((t) => (
      <Link key={t.id ?? t.to} to={t.to} onClick={() => onTileClick?.(t.id ?? t.to)}
        className="group min-h-[44px] min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <span aria-hidden="true" className={`flex h-11 w-11 items-center justify-center rounded-xl ${t.chip ?? 'bg-indigo-100 text-indigo-600'}`}>{t.icon}</span>
        <span className="mt-2 block break-words text-sm font-semibold text-slate-900 group-hover:text-indigo-700">{t.label}</span>
        {t.description && <span className="mt-0.5 hidden sm:block text-xs leading-snug text-slate-500">{t.description}</span>}
      </Link>))}
  </nav>);
export default NavigationTiles;
