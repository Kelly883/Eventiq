import React from 'react';

export const UserFilters = ({ filters, onFiltersChange }) => (
  <div className="bg-white shadow rounded-lg p-4">
    <div className="text-sm font-semibold text-gray-900">User Filters</div>
    <div className="mt-3 flex gap-3 flex-wrap">
      <input
        className="min-h-[44px] border rounded px-3 py-2 text-sm"
        aria-label="Search users by name or email"
        placeholder="Search name or email..."
        value={filters?.search ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, search: e.target.value })}
      />
      <select
        className="min-h-[44px] border rounded px-3 py-2 text-sm"
        value={filters?.role ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, role: e.target.value })}
        aria-label="Role"
      >
        <option value="">All roles</option>
        <option value="admin">Admin</option>
        <option value="organizer">Organizer</option>
        <option value="attendee">Attendee</option>
        <option value="superadmin">Superadmin</option>
        <option value="venue_staff">Venue staff</option>
      </select>
      <select
        className="min-h-[44px] border rounded px-3 py-2 text-sm"
        value={filters?.status ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, status: e.target.value })}
        aria-label="Status"
      >
        <option value="">All statuses</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
        <option value="pending">Pending</option>
      </select>
    </div>
  </div>
);
