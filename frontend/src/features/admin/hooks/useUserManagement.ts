import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type { AdminUser, AdminUserUpdate, AuditLog } from '../types/admin.types';
import { normalizePagination, type AdminPagination } from '../utils/pagination';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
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
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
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

  useEffect(() => {
    if (!selectedUser) {
      setAuditLogs([]);
      return;
    }
    let cancelled = false;
    adminApi
      .listAuditLogs({ targetType: 'user', perPage: 20 })
      .then((response) => {
        if (!cancelled) {
          setAuditLogs((response.data ?? []).filter((log) => log.targetId === selectedUser.id));
        }
      })
      .catch(() => {
        if (!cancelled) setAuditLogs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUser]);

  const runAction = useCallback(async (action: () => Promise<AdminUser>) => {
    setActionError(null);
    try {
      const updated = await action();
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setSelectedUser((prev) => (prev?.id === updated.id ? updated : prev));
      return updated;
    } catch (e) {
      setActionError(errorMessage(e, 'Action failed'));
      throw e;
    }
  }, []);

  const suspendUser = useCallback(
    (id: string, reason: string) => runAction(() => adminApi.suspendUser(id, { reason })),
    [runAction],
  );
  const unsuspendUser = useCallback(
    (id: string) => runAction(() => adminApi.unsuspendUser(id)),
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
