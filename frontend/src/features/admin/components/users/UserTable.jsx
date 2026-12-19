import React from 'react';
import { RoleBadge } from '../common/RoleBadge';
import { StatusBadge } from '../common/StatusBadge';

export const UserTable = ({ loading, users, onRowClick }) => {
  if (loading && !(users || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" />;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          <th className="py-2 px-2">Name</th>
          <th className="py-2 px-2">Email</th>
          <th className="py-2 px-2">Role</th>
          <th className="py-2 px-2">Status</th>
          <th className="py-2 px-2">Registered</th>
          <th className="py-2 px-2">Last login</th>
        </tr>
      </thead>
      <tbody>
        {(users || []).length === 0 ? (
          <tr><td colSpan={6} className="py-6 px-2 text-gray-500">No users</td></tr>
        ) : (
          users.map((u) => (
            <tr key={u.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(u)}>
              <td className="py-2 px-2 font-medium text-gray-900">{u.name ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{u.email ?? '—'}</td>
              <td className="py-2 px-2"><RoleBadge role={u.role} /></td>
              <td className="py-2 px-2"><StatusBadge status={u.status} /></td>
              <td className="py-2 px-2 text-gray-600">{u.registeredAt ? new Date(u.registeredAt).toLocaleDateString() : '—'}</td>
              <td className="py-2 px-2 text-gray-600">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
};
