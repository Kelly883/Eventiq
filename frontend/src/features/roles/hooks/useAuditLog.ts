import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import type { AuditLog } from '../types';

export interface UseAuditLogResult {
  auditLogs: AuditLog[];
  loading: boolean;
  error: string | null;
  fetchAuditLogs: () => Promise<void>;
}

const errText = (e: unknown): string =>
  (e as { response?: { data?: { message?: string } } })?.response?.data?.message
  ?? (e instanceof Error ? e.message : 'Failed to load audit logs.');

/** Audit logs backed by GET /admin/audit-logs (paginated envelope). */
export const useAuditLog = (): UseAuditLogResult => {
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const fetchAuditLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/admin/audit-logs');
      const payload = res.data ?? {};
      const rows = Array.isArray(payload) ? payload : (payload.data ?? []);
      if (mounted.current) setAuditLogs(rows as AuditLog[]);
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchAuditLogs(); }, [fetchAuditLogs]);

  return { auditLogs, loading, error, fetchAuditLogs };
};
