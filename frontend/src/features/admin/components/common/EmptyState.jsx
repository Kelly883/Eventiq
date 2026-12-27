import React from 'react';
import { AdminIcon, adminIconName } from './AdminIcon';
const ICONS = { inbox: 'inbox', search: 'search', users: 'users', events: 'calendar', payments: 'card', alerts: 'bell' };
export const EmptyState = ({ title = 'Nothing here', description, illustration, icon, actionButton, action }) => {
  const name = ICONS[illustration ?? icon] ?? adminIconName(illustration ?? icon) ?? 'inbox';
  return (
  <div className="p-8 text-center">
    <div aria-hidden="true" className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600"><AdminIcon name={name} size={26} /></div>
    <div className="mt-3 text-sm font-semibold text-gray-900">{title}</div>
    {description && <div className="mt-1 text-sm text-gray-500">{description}</div>}
    {(actionButton ?? action) && <div className="mt-4">{actionButton ?? action}</div>}
  </div>);
};
export default EmptyState;
