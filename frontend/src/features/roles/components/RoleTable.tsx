import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import RoleBadge from './RoleBadge';
import type { User, SortDirection, SortState, OptimisticUpdate } from '../types';
import './RolesComponents.css';

interface SortIconProps {
  active: boolean;
  direction: SortDirection;
}

const SortIcon: React.FC<SortIconProps> = ({ active, direction }) => (
  <span className="role-table__sort" aria-hidden="true">
    {active ? (direction === 'asc' ? '↑' : '↓') : '↕'}
  </span>
);

interface SortButtonProps {
  active: boolean;
  direction: SortDirection;
  onClick: () => void;
  children: React.ReactNode;
}

const SortButton: React.FC<SortButtonProps> = ({ active, direction, onClick, children }) => {
  // Native button click already fires on Enter/Space; a keydown
  // handler here would sort twice per keypress.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Sort by ${children}`}
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      className="role-table__sort-btn"
    >
      {children}
      <SortIcon active={active} direction={direction} />
    </button>
  );
};

interface RoleTableProps {
  users: User[];
  isLoading?: boolean;
  onSelectUser?: (userId: string, checked: boolean) => void;
  onSelectAll?: (checked: boolean) => void;
  selectedUserIds?: string[];
  onSort?: (key: string, direction: SortDirection) => void;
  sortKey?: string;
  sortDirection?: SortDirection;
  error?: string;
  onRetry?: () => void;
  pageSize?: number;
  ariaLabel?: string;
}

const RoleTable: React.FC<RoleTableProps> = ({
  users = [],
  isLoading = false,
  onSelectUser,
  onSelectAll,
  selectedUserIds = [],
  onSort,
  sortKey,
  sortDirection,
  error,
  onRetry,
  pageSize = 20,
  ariaLabel = 'User roles and permissions',
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [internalSort, setInternalSort] = useState<{ key?: string; direction: SortDirection }>({ direction: 'asc' });
  const effectiveSortKey = sortKey ?? internalSort.key;
  const effectiveSortDirection = sortDirection ?? internalSort.direction;
  const expandableRefs = useRef<Record<string, HTMLDivElement>>({});
  const [currentPage, setCurrentPage] = useState(0);

  const allSelected = users.length > 0 && selectedUserIds.length === users.length;
  const someSelected = selectedUserIds.length > 0 && !allSelected;

  const handleSort = useCallback(
    (key: string) => {
      const direction = effectiveSortKey === key && effectiveSortDirection === 'asc' ? 'desc' : 'asc';
      if (onSort) {
        onSort(key, direction);
      } else {
        // PRD props do not require onSort: sort internally so the
        // header buttons are never dead controls.
        setInternalSort({ key, direction });
      }
    },
    [onSort, effectiveSortKey, effectiveSortDirection]
  );

  const sortedUsers = useMemo(() => {
    if (!effectiveSortKey) return users;
    return [...users].sort((a, b) => {
      const aVal = a?.[effectiveSortKey as keyof User];
      const bVal = b?.[effectiveSortKey as keyof User];

      if (effectiveSortKey === 'permission_count') {
        const aNum = typeof aVal === 'number' ? aVal : Number(aVal) || 0;
        const bNum = typeof bVal === 'number' ? bVal : Number(bVal) || 0;
        return effectiveSortDirection === 'asc' ? aNum - bNum : bNum - aNum;
      }

      if (effectiveSortKey === 'created_at') {
        const aDate = aVal ? new Date(aVal as string).getTime() : 0;
        const bDate = bVal ? new Date(bVal as string).getTime() : 0;
        return effectiveSortDirection === 'asc' ? aDate - bDate : bDate - aDate;
      }

      const aStr = String(aVal ?? '').toLowerCase();
      const bStr = String(bVal ?? '').toLowerCase();
      if (aStr < bStr) return effectiveSortDirection === 'asc' ? -1 : 1;
      if (aStr > bStr) return effectiveSortDirection === 'asc' ? 1 : -1;
      return 0;
    });
  }, [users, effectiveSortKey, effectiveSortDirection]);

  const totalPages = Math.max(1, Math.ceil(sortedUsers.length / pageSize));
  const safePage = Math.min(currentPage, totalPages - 1);
  const paginatedUsers = useMemo(() => {
    const start = safePage * pageSize;
    return sortedUsers.slice(start, start + pageSize);
  }, [sortedUsers, safePage, pageSize]);

  useEffect(() => {
    if (safePage !== currentPage) {
      setCurrentPage(safePage);
    }
  }, [safePage, currentPage]);

  useEffect(() => {
    setCurrentPage(0);
  }, [sortedUsers.length]);

  const handleToggleExpand = useCallback((userId: string) => {
    setExpandedId((prev) => (prev === userId ? null : userId));
  }, []);

  useEffect(() => {
    if (expandedId && expandableRefs.current[expandedId]) {
      expandableRefs.current[expandedId].focus();
    }
  }, [expandedId]);

  if (isLoading) {
    return (
      <div className="role-table__skeleton" role="status" aria-label="Loading users">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="role-table__skeleton-row" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="role-table__error" role="alert">
        <p className="role-table__error-message">{error}</p>
        {onRetry && (
          <button type="button" onClick={onRetry} className="role-table__retry">
            Retry
          </button>
        )}
      </div>
    );
  }

  if (!users.length) {
    return (
      <div className="role-table__empty" role="status">
        <p>No users found. Try adjusting your search or filters.</p>
      </div>
    );
  }

  return (
    <div className="role-table-wrapper">
      <table className="role-table" data-testid="role-table" aria-label={ariaLabel}>
        <caption className="role-table__caption">User roles and permissions</caption>
        <thead>
          <tr>
            <th className="role-table__th role-table__th--checkbox" scope="col">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                onChange={(e) => onSelectAll?.(e.target.checked)}
                aria-label="Select all users"
                data-testid="select-all-users"
              />
            </th>
            <th className="role-table__th" scope="col">
              <SortButton
                active={effectiveSortKey === 'email'}
                direction={effectiveSortDirection || 'asc'}
                onClick={() => handleSort('email')}
              >
                Email
              </SortButton>
            </th>
            <th className="role-table__th" scope="col">
              <SortButton
                active={effectiveSortKey === 'name'}
                direction={effectiveSortDirection || 'asc'}
                onClick={() => handleSort('name')}
              >
                Name
              </SortButton>
            </th>
            <th className="role-table__th" scope="col">
              <SortButton
                active={effectiveSortKey === 'role'}
                direction={effectiveSortDirection || 'asc'}
                onClick={() => handleSort('role')}
              >
                Role
              </SortButton>
            </th>
            <th className="role-table__th" scope="col">
              <SortButton
                active={effectiveSortKey === 'permission_count'}
                direction={effectiveSortDirection || 'asc'}
                onClick={() => handleSort('permission_count')}
              >
                Permissions
              </SortButton>
            </th>
            <th className="role-table__th" scope="col">
              <SortButton
                active={effectiveSortKey === 'created_at'}
                direction={effectiveSortDirection || 'asc'}
                onClick={() => handleSort('created_at')}
              >
                Created
              </SortButton>
            </th>
            <th className="role-table__th" scope="col">
              <span className="role-table__th-text">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {paginatedUsers.map((user) => {
            const isSelected = selectedUserIds.includes(user.id);
            const isExpanded = expandedId === user.id;

            return (
              <React.Fragment key={user.id}>
                <tr
                  className={`role-table__row ${isSelected ? 'role-table__row--selected' : ''}`}
                  data-testid={`user-row-${user.id}`}
                >
                  <td className="role-table__td role-table__td--checkbox">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(e) => {
                        onSelectUser?.(user.id, e.target.checked);
                      }}
                      aria-label={`Select ${user.email}`}
                      data-testid={`select-user-${user.id}`}
                    />
                  </td>
                  <td className="role-table__td role-table__td--text" title={user.email} data-testid={`user-email-${user.id}`}>
                    {user.email}
                  </td>
                  <td className="role-table__td role-table__td--text" title={user.name} data-testid={`user-name-${user.id}`}>
                    {user.name}
                  </td>
                  <td className="role-table__td" data-testid={`user-role-${user.id}`}>
                    <RoleBadge role={user.role} size="sm" />
                  </td>
                  <td className="role-table__td" data-testid={`user-permission-count-${user.id}`}>
                    {user.permission_count ?? 0}
                  </td>
                  <td className="role-table__td role-table__td--text" data-testid={`user-created-${user.id}`}>
                    {user.created_at ? new Date(user.created_at).toLocaleDateString() : '—'}
                  </td>
                  <td className="role-table__td role-table__td--actions" data-testid={`user-actions-${user.id}`}>
        <button
          type="button"
          onClick={() => handleToggleExpand(user.id)}
          aria-expanded={isExpanded}
          aria-controls={`expand-${user.id}`}
          aria-label={isExpanded ? `Collapse ${user.email}` : `Expand ${user.email}`}
          className="role-table__expand-btn"
          id={`expand-btn-${user.id}`}
        >
          {isExpanded ? '−' : '+'}
        </button>
                  </td>
                </tr>
                {isExpanded && (
                  <tr
                    id={`expand-${user.id}`}
                    className="role-table__expand"
                    data-testid={`user-expand-${user.id}`}
                  >
                    <td colSpan={7}>
                      <div
                        className="role-table__expand-content"
                        ref={(el) => {
                          expandableRefs.current[user.id] = el as HTMLDivElement;
                        }}
                        tabIndex={-1}
                        role="region"
                        aria-labelledby={`expand-btn-${user.id}`}
                        aria-label={`Permissions for ${user.email}`}
                      >
                        <strong>Permissions:</strong>
                        {user.permissions?.length ? (
                          <ul className="role-table__permission-list">
                            {user.permissions.map((perm) => (
                              <li key={perm.id || perm.name}>{perm.name}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="role-table__empty-permissions">No permissions assigned.</p>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
      {totalPages > 1 && (
        <div className="role-table__pagination" data-testid="role-table-pagination">
          <button
            type="button"
            onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
            className="role-table__page-btn"
            data-testid="role-table-prev"
          >
            Previous
          </button>
          <span className="role-table__page-info" data-testid="role-table-page-info">
            Page {safePage + 1} of {totalPages} ({sortedUsers.length} total)
          </span>
          <button
            type="button"
            onClick={() => setCurrentPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={safePage >= totalPages - 1}
            className="role-table__page-btn"
            data-testid="role-table-next"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
};

export default RoleTable;
