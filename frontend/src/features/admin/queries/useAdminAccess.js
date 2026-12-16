import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adminApi } from '../services/apiClient'
import { adminKeys } from '../../../lib/queryKeys'

export const ADMIN_ACCESS_QUERY_KEY = adminKeys.access()

const fetchAdminAccess = async () => {
  // No dedicated /admin/access endpoint: probe a cheap admin-only list.
  // 200 => admin, 401/403 => not admin.
  try {
    await adminApi.listUsers({ perPage: 1 })
    return { isAdmin: true, role: 'admin' }
  } catch (error) {
    if (error?.response?.status === 401 || error?.response?.status === 403) {
      return { isAdmin: false, role: null }
    }
    throw error
  }
}

export const useAdminAccess = () => {
  return useQuery({
    queryKey: adminKeys.access(),
    queryFn: fetchAdminAccess,
    staleTime: 60_000,
    retry: 1,
  })
}

export const invalidateAdminAccess = () => {
  const queryClient = useQueryClient()
  return queryClient.invalidateQueries({ queryKey: adminKeys.access() })
}
