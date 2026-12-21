import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type { AdminUser, AdminUserUpdate, AuditLog } from '../types/admin.types';
import { normalizePagination, type AdminPagination } from '../utils/pagination';
import { showToast } from '../../../lib/api';
import { adminErrorMessage, adminErrorStatus, reportAdminError } from '../utils/adminErrors';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return adminErrorMessage(err, fallback);
};

/**
 * Filters (incl. page/perPage) are owned by the page via URL state.
 * Previous rows stay on screen while refetching: `loading` is only the
 * initial load, `isRefetching` covers page/filter changes, so tables
 * and filter inputs never unmount (focus preserved).
 */
export const useUserManagement = (filters: AdminListFilters = {}) => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [pagination, setPagination] = useState<AdminPagination>({
    total: 0,
    perPage: filters.perPage ?? 20,
    currentPage: filters.page ?? 1,
    lastPage: 1,
  });
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);
  const filtersKey = JSON.stringify(filters);

  const fetchUsers = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const parsed = JSON.parse(filtersKey) as AdminListFilters;
      const response = await adminApi.listUsers(parsed);
      if (seq !== requestSeq.current) return;
      setUsers(response.data ?? []);
      setPagination(normalizePagination(response, { page: parsed.page, perPage: parsed.perPage }));
      setError(null);
      setErrorStatus(null);
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
      reportAdminError(e, 'users');
      setErrorStatus(adminErrorStatus(e));
      setError(errorMessage(e, 'Failed to load users'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [filtersKey]);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers]);

  // Selected-user detail + audit trail. target_id is filtered
  // server-side (AdminAuditLogController supports it) — filtering the
  // first 20 user-target logs client-side hid older entries for the
  // selected user. Detail fetch merges fresh fields over the list row;
  // a failure keeps the row data (never blanks the panel).
  const selectedUserId = selectedUser?.id;
  useEffect(() => {
    if (!selectedUserId) {
      setAuditLogs([]);
      return undefined;
    }
    let cancelled = false;
    adminApi
      .listAuditLogs({ targetType: 'user', target_id: selectedUserId, perPage: 20 })
      .then((response) => {
        if (!cancelled) setAuditLogs(response.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setAuditLogs([]);
      });
    adminApi
      .getUser(selectedUserId)
      .then((detail) => {
        if (!cancelled && detail) {
          setSelectedUser((prev) => (prev?.id === selectedUserId ? { ...prev, ...detail } : prev));
        }
      })
      .catch(() => { /* list row remains authoritative enough to show */ });
    return () => {
      cancelled = true;
    };
  }, [selectedUserId]);

  const runAction = useCallback(async (action: () => Promise<AdminUser>, successTitle = 'User updated') => {
    setActionError(null);
    try {
      const updated = await action();
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setSelectedUser((prev) => (prev?.id === updated.id ? updated : prev));
      showToast(successTitle, updated.email ?? '', 'success');
      return updated;
    } catch (e) {
      reportAdminError(e, 'users-action');
      const message = errorMessage(e, 'Action failed');
      setActionError(message);
      showToast('Action failed', `${message} Use Retry in the dialog to try again.`, 'error');
      throw e;
    }
  }, []);

  const suspendUser = useCallback(
    (id: string, reason: string) => runAction(() => adminApi.suspendUser(id, { reason }), 'User suspended'),
    [runAction],
  );
  const unsuspendUser = useCallback(
    (id: string) => runAction(() => adminApi.unsuspendUser(id), 'User unsuspended'),
    [runAction],
  );
  const updateUser = useCallback(
    (id: string, payload: AdminUserUpdate) => runAction(() => adminApi.updateUser(id, payload)),
    [runAction],
  );

  return {
    loading,
    isRefetching,
    error,
    errorStatus,
    actionError,
    users,
    total: pagination.total,
    pagination,
    selectedUser,
    setSelectedUser,
    auditLogs,
    suspendUser,
    unsuspendUser,
    updateUser,
    refetch: fetchUsers,
  };
};
