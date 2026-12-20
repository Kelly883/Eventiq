import React from 'react';
import { Link } from 'react-router-dom';
// Six core PRD tiles (2x3) + approvals/roles shortcuts the console also needs.
const TILES = [
  { id: 'users', label: 'User Management', to: '/admin/users', icon: '👥', description: 'Accounts, roles and suspensions' },
  { id: 'events', label: 'Event Moderation', to: '/admin/events', icon: '📅', description: 'Review and moderate events' },
  { id: 'payments', label: 'Payment Reconciliation', to: '/admin/payments', icon: '💳', description: 'Payments and settlements' },
  { id: 'disputes', label: 'Dispute Resolution', to: '/admin/refunds/dashboard', icon: '💰', description: 'Refunds and disputes' },
  { id: 'settings', label: 'System Configuration', to: '/admin/settings', icon: '⚙️', description: 'Platform settings and templates' },
  { id: 'reports', label: 'Reports', to: '/admin/compliance/audit-logs', icon: '📋', description: 'Audit logs and compliance reports' },
  { id: 'approvals', label: 'Pending approvals', to: '/admin/approvals', icon: '✅', description: 'Second-admin approvals' },
  { id: 'roles', label: 'Roles', to: '/admin/roles', icon: '🛡️', description: 'Admin roles and permissions' },
];
export const NavigationTiles = ({ onTileClick, tiles = TILES }) => (
  <nav aria-label="Admin sections" className="grid grid-cols-2 gap-3 md:grid-cols-3">
    {tiles.map((t) => (
      <Link key={t.id ?? t.to} to={t.to} onClick={() => onTileClick?.(t.id ?? t.to)}
        className="min-h-[44px] rounded border bg-white p-4 hover:bg-gray-50">
        <span aria-hidden className="text-xl">{t.icon}</span>
        <span className="mt-1 block text-sm font-semibold text-gray-900">{t.label}</span>
        {t.description && <span className="mt-0.5 block text-xs text-gray-500">{t.description}</span>}
      </Link>))}
  </nav>);
export default NavigationTiles;
