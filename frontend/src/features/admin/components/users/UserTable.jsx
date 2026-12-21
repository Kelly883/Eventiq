import React from 'react';
import { RoleBadge } from '../common/RoleBadge';
import { StatusBadge } from '../common/StatusBadge';

export const UserTable = ({ loading, users, onRowClick, selectedIds = null, onToggleSelect = null }) => {
  if (loading && !(users || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" role="status" aria-label="Loading users" />;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm" aria-label="Users">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          {onToggleSelect && <th scope="col" className="py-2 px-2"><span className="sr-only">Select for bulk action</span></th>}
          <th scope="col" className="py-2 px-2">Name</th>
          <th scope="col" className="py-2 px-2">Email</th>
          <th scope="col" className="py-2 px-2">Role</th>
          <th scope="col" className="py-2 px-2">Status</th>
          <th scope="col" className="py-2 px-2">Registered</th>
          <th scope="col" className="py-2 px-2">Last login</th>
          <th scope="col" className="py-2 px-2"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {(users || []).length === 0 ? (
          <tr><td colSpan={onToggleSelect ? 8 : 7} className="py-6 px-2 text-gray-500">No users found</td></tr>
        ) : (
          users.map((u) => (
            <tr key={u.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(u)}>
              {onToggleSelect && (
                <td className="py-2 px-2" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" className="h-4 w-4 accent-indigo-600"
                    aria-label={`Select user ${u.name ?? u.email ?? u.id} for bulk action`}
                    checked={Boolean(selectedIds?.has(u.id))}
                    onChange={(e) => onToggleSelect(u, e.target.checked)} />
                </td>
              )}
              <td className="py-2 px-2 font-medium text-gray-900"><button type="button" className="min-h-[44px] text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2" aria-label={`View user ${u.name ?? '—'}`} onClick={(e) => { e.stopPropagation(); onRowClick?.(u); }}>{u.name ?? '—'}</button></td>
              <td className="py-2 px-2 text-gray-600">{u.email ?? '—'}</td>
              <td className="py-2 px-2"><RoleBadge role={u.role} /></td>
              <td className="py-2 px-2"><StatusBadge status={u.status} /></td>
              <td className="py-2 px-2 text-gray-600">{u.registeredAt ? new Date(u.registeredAt).toLocaleDateString() : '—'}</td>
              <td className="py-2 px-2 text-gray-600">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</td>
            <td className="py-2 px-2"><button type="button" className="min-h-[44px] underline" onClick={(e) => { e.stopPropagation(); onRowClick?.(u); }}>View Profile</button></td>
            </tr>
          ))
        )}
      </tbody>
    </table></div>
  );
};
