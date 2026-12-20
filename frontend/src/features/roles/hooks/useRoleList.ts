import { useCallback, useEffect, useRef, useState } from 'react';
import { roleService } from '../services/roleService';
import type { Role } from '../types';

export interface UseRoleListResult {
  roles: Role[];
  loading: boolean;
  error: string | null;
  fetchRoles: () => Promise<void>;
}

const errText = (e: unknown): string =>
  (e as { response?: { data?: { message?: string } } })?.response?.data?.message
  ?? (e instanceof Error ? e.message : 'Failed to load roles.');

/** Real role list backed by GET /admin/roles via roleService. */
export const useRoleList = (): UseRoleListResult => {
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const fetchRoles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await roleService.getRoles();
      if (mounted.current) setRoles(data as Role[]);
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchRoles(); }, [fetchRoles]);

  return { roles, loading, error, fetchRoles };
};
