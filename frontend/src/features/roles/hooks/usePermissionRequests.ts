import { useCallback, useEffect, useRef, useState } from 'react';
import { roleService } from '../services/roleService';
import type { PermissionRequest } from '../types';

export interface UsePermissionRequestsResult {
  requests: PermissionRequest[];
  loading: boolean;
  error: string | null;
  fetchRequests: () => Promise<void>;
  approveRequest: (requestId: string) => Promise<void>;
  rejectRequest: (requestId: string, reason?: string) => Promise<void>;
}

const errText = (e: unknown): string =>
  (e as { response?: { data?: { message?: string } } })?.response?.data?.message
  ?? (e instanceof Error ? e.message : 'Failed to load permission requests.');

/** Permission-request queue backed by /admin/permission-requests. */
export const usePermissionRequests = (): UsePermissionRequestsResult => {
  const [requests, setRequests] = useState<PermissionRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const fetchRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await roleService.listPermissionRequests();
      if (mounted.current) setRequests(data as PermissionRequest[]);
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchRequests(); }, [fetchRequests]);

  const approveRequest = useCallback(async (requestId: string) => {
    await roleService.approvePermissionRequest(requestId);
    await fetchRequests();
  }, [fetchRequests]);

  const rejectRequest = useCallback(async (requestId: string, reason?: string) => {
    await roleService.rejectPermissionRequest(requestId, reason);
    await fetchRequests();
  }, [fetchRequests]);

  return { requests, loading, error, fetchRequests, approveRequest, rejectRequest };
};
