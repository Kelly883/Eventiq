import React from 'react';
import { Link } from 'react-router-dom';

const TILES = [
  { label: 'Users', to: '/admin/users' },
  { label: 'Event moderation', to: '/admin/events' },
  { label: 'Pending approvals', to: '/admin/approvals' },
  { label: 'Payments', to: '/admin/payments' },
  { label: 'Refunds', to: '/admin/refunds' },
  { label: 'Roles', to: '/admin/roles' },
  { label: 'Audit logs', to: '/admin/compliance/audit-logs' },
  { label: 'Settings', to: '/admin/settings' },
];

export const NavigationTiles = () => (
  <nav aria-label="Admin sections" className="grid grid-cols-2 md:grid-cols-4 gap-3">
    {TILES.map((t) => (
      <Link
        key={t.to}
        to={t.to}
        className="p-3 rounded border bg-white hover:bg-gray-50 text-sm font-medium text-gray-900 text-center"
      >
        {t.label}
      </Link>
    ))}
  </nav>
);
