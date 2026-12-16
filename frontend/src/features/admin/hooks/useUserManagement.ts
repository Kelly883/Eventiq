import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type { AdminUser, AdminUserUpdate, AuditLog } from '../types/admin.types';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

export const useUserManagement = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [filters, setFilters] = useState<AdminListFilters>({});
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.listUsers(filters);
      setUsers(response.data);
      setTotal(response.total);
    } catch (e) {
      setError(errorMessage(e, 'Failed to load users'));
    } finally {
      setLoading(false);
    }
  }, [filters]);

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
          setAuditLogs(response.data.filter((log) => log.targetId === selectedUser.id));
        }
      })
      .catch(() => {
        if (!cancelled) setAuditLogs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUser]);

  const runAction = useCallback(
    async (action: () => Promise<AdminUser>) => {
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
    },
    []
  );

  const suspendUser = useCallback(
    (id: string, reason: string) => runAction(() => adminApi.suspendUser(id, { reason })),
    [runAction]
  );
  const unsuspendUser = useCallback(
    (id: string) => runAction(() => adminApi.unsuspendUser(id)),
    [runAction]
  );
  const updateUser = useCallback(
    (id: string, payload: AdminUserUpdate) => runAction(() => adminApi.updateUser(id, payload)),
    [runAction]
  );

  return {
    loading,
    error,
    actionError,
    users,
    total,
    selectedUser,
    filters,
    setFilters,
    setSelectedUser,
    auditLogs,
    suspendUser,
    unsuspendUser,
    updateUser,
    refetch: fetchUsers,
  };
};
