import React from 'react';
const ICONS = { inbox: '📥', search: '🔍', users: '👥', events: '📅', payments: '💳', alerts: '🔔' };
export const EmptyState = ({ title = 'Nothing here', description, illustration, icon, actionButton, action }) => (
  <div className="p-8 text-center">
    <div aria-hidden className="text-3xl">{ICONS[illustration ?? icon] ?? illustration ?? icon ?? ICONS.inbox}</div>
    <div className="mt-2 text-sm font-semibold text-gray-900">{title}</div>
    {description && <div className="mt-1 text-sm text-gray-500">{description}</div>}
    {(actionButton ?? action) && <div className="mt-4">{actionButton ?? action}</div>}
  </div>);
export default EmptyState;
