import { useCallback, useRef, useState } from 'react';
import { roleService } from '../services/roleService';

export interface UsePermissionUpdateResult {
  updatePermission: (roleId: string | number, permissionIds: Array<string | number>) => Promise<void>;
  loading: boolean;
  error: string | null;
}

const errText = (e: unknown): string =>
  (e as { response?: { data?: { message?: string } } })?.response?.data?.message
  ?? (e instanceof Error ? e.message : 'Failed to update permissions.');

/** Replace a role's permission set via PUT /admin/roles/{id}/permissions. */
export const usePermissionUpdate = (): UsePermissionUpdateResult => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const updatePermission = useCallback(async (roleId: string | number, permissionIds: Array<string | number>) => {
    setLoading(true);
    setError(null);
    try {
      await roleService.updateRolePermissions(roleId, permissionIds);
    } catch (e) {
      if (mounted.current) setError(errText(e));
      throw e;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  return { updatePermission, loading, error };
};
