import React from 'react';
// PRD 183: admin purple, organizer blue, attendee gray.
const colors = {
  admin: 'bg-purple-100 text-purple-800', superadmin: 'bg-purple-100 text-purple-800',
  organizer: 'bg-blue-100 text-blue-800', attendee: 'bg-gray-100 text-gray-700', user: 'bg-gray-100 text-gray-700',
};
export const RoleBadge = ({ role }) => (
  <span data-role={role ?? 'unknown'} className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${colors[role] ?? 'bg-gray-100 text-gray-700'}`}>
    {role ?? '—'}
  </span>
);
export default RoleBadge;
