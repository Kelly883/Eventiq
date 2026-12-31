/** TypeScript twin of roleService.js (vite resolves .js, tsc .ts); keep in sync. */
import { api } from '../../../lib/api';
import { CreateRoleSchema, UpdateRoleSchema, PermissionIdsSchema } from '../validation/role';

/**
 * Admin roles / permissions / maker-checker API.
 * Existing backend contracts:
 *   GET    /admin/roles                       -> [{id,name,description,isSystemRole,permissions:[name],users_count}]
 *   POST   /admin/roles                       {name, description?} -> {role}
 *   PUT    /admin/roles/{id}                  {name?, description?} (403 system roles)
 *   DELETE /admin/roles/{id}                  (403 system roles)
 *   GET    /admin/permissions                 -> {data:[{id,name,description}]}
 *   PUT    /admin/roles/{id}/permissions      {permissions:[permissionId]}
 *   POST   /admin/roles/assign                {userIds, roleId, reason?}
 *          -> 200 {updated} or 202 {requires_second_approval, requests}
 *             when granting admin (maker-checker: second admin approves)
 *   GET    /admin/roles/requests?page&limit   -> {requests,total,page,limit}
 *   POST   /admin/roles/requests/{id}/approve (403 if requester == approver)
 *   POST   /admin/roles/requests/{id}/reject
 *   GET    /admin/permission-requests         -> {data:[...]} (all, latest 200)
 *   POST   /admin/permission-requests/{id}/approve
 *   POST   /admin/permission-requests/{id}/reject {approvalReason?}
 * Defensive normalization also accepts {data, meta} envelopes in case
 * the parallel backend unifies pending approvals under one shape.
 */

const asArray = (payload: any, keys: string[] = ['data']): any[] => {
  if (Array.isArray(payload)) return payload;
  for (const key of keys) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
};

export function normalizeRole(role: any): any {
  return {
    ...role,
    permissions: (role?.permissions ?? []).map((p: any) => (typeof p === 'string' ? p : p?.name)).filter(Boolean),
    usersCount: role?.users_count ?? role?.usersCount ?? 0,
  };
}

export function normalizeRoleRequest(req: any): any {
  return {
    id: req.id,
    status: req.status ?? 'pending',
    reason: req.reason ?? null,
    createdAt: req.created_at ?? req.createdAt ?? null,
    requester: req.requester ?? (req.requester_id ? { id: req.requester_id } : null),
    requesterId: req.requester?.id ?? req.requester_id ?? req.requesterId ?? null,
    targetUser: req.targetUser ?? req.target_user ?? (req.target_user_id ? { id: req.target_user_id } : null),
    role: req.role ?? (req.role_id ? { id: req.role_id } : null),
  };
}

export function normalizePermissionRequest(req: any): any {
  return {
    id: req.id,
    status: req.status ?? 'pending',
    reason: req.reason ?? null,
    createdAt: req.created_at ?? req.createdAt ?? null,
    user: req.user ?? (req.userId ? { id: req.userId } : null),
    permission: req.permission ?? (req.permissionId ? { id: req.permissionId } : null),
  };
}

export const roleService = {
  getRoles: async () => asArray((await api.get('/admin/roles')).data).map(normalizeRole),

  createRole: async ({ name, description }: { name: string; description?: string }) => {
    const valid = CreateRoleSchema.parse({ name, description });
    const res = await api.post('/admin/roles', { name: valid.name, description: valid.description || undefined });
    return normalizeRole(res.data?.role ?? res.data?.data ?? res.data);
  },

  updateRole: async (roleId: string | number, { name, description }: { name?: string; description?: string }) => {
    const valid = UpdateRoleSchema.parse({ name, description });
    const res = await api.put(`/admin/roles/${encodeURIComponent(roleId)}`, { name: valid.name, description: valid.description });
    return normalizeRole(res.data?.role ?? res.data?.data ?? res.data);
  },

  deleteRole: async (roleId: string | number) => {
    const res = await api.delete(`/admin/roles/${encodeURIComponent(roleId)}`);
    return res.data;
  },

  getPermissions: async () => asArray((await api.get('/admin/permissions')).data),

  updateRolePermissions: async (roleId: string | number, permissionIds: Array<string | number>) => {
    const res = await api.put(`/admin/roles/${encodeURIComponent(roleId)}/permissions`, {
      permissions: PermissionIdsSchema.parse(permissionIds),
    });
    return res.data;
  },

  /**
   * Assign a role. Returns { requiresSecondApproval, requests, updated,
   * message } — granting admin creates pending requests instead of
   * applying immediately (202).
   */
  assignRole: async ({ userIds, roleId, reason, confirmHighRisk }: { userIds: string[]; roleId: string | number; reason?: string; confirmHighRisk?: boolean }) => {
    // Step 325: never send an empty assignment — the backend rejects
    // userIds min:1 / missing roleId, so fail fast with friendly copy
    // instead of a raw 400 (or a silent no-op in bulk UI state).
    const ids = (Array.isArray(userIds) ? userIds : []).filter(
      (id) => id !== '' && id != null,
    );
    if (ids.length === 0) {
      throw new Error('Select at least one user to assign a role to.');
    }
    if (roleId === '' || roleId == null || Number(roleId) === 0) {
      throw new Error('Select a role to assign.');
    }
    const res = await api.post('/admin/roles/assign', {
      userIds: ids,
      roleId,
      reason: reason || undefined,
      // Audit 2026-12-30 #18: assigning a role carrying high-risk
      // permissions requires explicit confirmation + reason
      // server-side; callers pass this only from their confirm
      // dialog (which also collects the reason).
      confirmHighRisk: confirmHighRisk || undefined,
    });
    return {
      requiresSecondApproval: Boolean(res.data?.requires_second_approval ?? res.status === 202),
      requests: res.data?.requests ?? [],
      updated: res.data?.updated ?? 0,
      message: res.data?.message ?? '',
    };
  },

  listRoleRequests: async ({ page = 1, limit = 20 }: { page?: number; limit?: number } = {}) => {
    const res = await api.get('/admin/roles/requests', { params: { page, limit } });
    const payload = res.data ?? {};
    return {
      requests: asArray(payload, ['requests', 'data']).map(normalizeRoleRequest),
      total: payload.total ?? payload.meta?.total ?? asArray(payload, ['requests', 'data']).length,
      page: payload.page ?? payload.meta?.current_page ?? page,
      limit: payload.limit ?? payload.meta?.per_page ?? limit,
    };
  },

  approveRoleRequest: async (requestId: string, reason?: string) => {
    const res = await api.post(`/admin/roles/requests/${encodeURIComponent(requestId)}/approve`, {
      reason: reason || undefined,
    });
    return res.data;
  },

  rejectRoleRequest: async (requestId: string, reason?: string) => {
    const res = await api.post(`/admin/roles/requests/${encodeURIComponent(requestId)}/reject`, {
      reason: reason || undefined,
    });
    return res.data;
  },

  listPermissionRequests: async () => {
    const res = await api.get('/admin/permission-requests');
    return asArray(res.data).map(normalizePermissionRequest);
  },

  approvePermissionRequest: async (requestId: string) => {
    const res = await api.post(`/admin/permission-requests/${encodeURIComponent(requestId)}/approve`);
    return res.data;
  },

  rejectPermissionRequest: async (requestId: string, reason?: string) => {
    const res = await api.post(`/admin/permission-requests/${encodeURIComponent(requestId)}/reject`, {
      approvalReason: reason || undefined,
    });
    return res.data;
  },


  /**
   * Generic maker-checker queue (admin creation, ticket purge,
   * destructive settings, role deletion, event cancel with sales):
   *   GET  /admin/approvals?status=pending&page&perPage
   *        -> {data:[{id,type,status,requesterId,targetType,targetId,
   *                   payload,reason,expiresAt,createdAt,requester,canApprove}],
   *            currentPage,lastPage,perPage,total}
   *   POST /admin/approvals/{id}/approve
   *   POST /admin/approvals/{id}/reject {reason?}
   * Requester can neither approve nor reject their own request.
   */
  listApprovals: async ({ page = 1, perPage = 20, status = 'pending' }: { page?: number; perPage?: number; status?: string } = {}) => {
    const res = await api.get('/admin/approvals', { params: { page, perPage, status } });
    const payload = res.data ?? {};
    return {
      approvals: asArray(payload, ['data', 'approvals']),
      total: payload.total ?? payload.meta?.total ?? asArray(payload, ['data', 'approvals']).length,
      page: payload.currentPage ?? payload.meta?.current_page ?? page,
      perPage: payload.perPage ?? payload.meta?.per_page ?? perPage,
      lastPage: payload.lastPage ?? payload.meta?.last_page ?? 1,
    };
  },

  approveApproval: async (approvalId: string) => {
    const res = await api.post(`/admin/approvals/${encodeURIComponent(approvalId)}/approve`);
    return res.data;
  },

  rejectApproval: async (approvalId: string, reason?: string) => {
    const res = await api.post(`/admin/approvals/${encodeURIComponent(approvalId)}/reject`, {
      reason: reason || undefined,
    });
    return res.data;
  },


  /** Step 191 user table: GET /admin/users/list?search&role&page&limit */
  listUsers: async ({ search, role, permissionStatus, sort, page = 1, limit = 20 }: any = {}) => {
    const res = await api.get('/admin/users/list', {
      params: { search: search || undefined, role: role || undefined, permission_status: permissionStatus || undefined, sort: sort || undefined, page, limit },
    });
    return {
      users: res.data?.users ?? [],
      total: res.data?.total ?? 0,
      page: res.data?.page ?? page,
      limit: res.data?.limit ?? limit,
    };
  },

  /** Step 191 direct-permission grant/revoke for one user. */
  updateUserPermissions: async ({ userId, permissionIds, action, reason, confirmHighRisk }: any) => {
    const res = await api.post('/admin/permissions/update', {
      userId, permissionIds, action,
      reason: reason || undefined,
      confirmHighRisk: confirmHighRisk || undefined,
    });
    return res.data;
  },

  /** Step 191 audit timeline: GET /admin/audit-log/list */
  listAuditLog: async ({ page = 1, limit = 10, action, targetUserId }: any = {}) => {
    const res = await api.get('/admin/audit-log/list', { params: { page, limit, action: action || undefined, targetUserId: targetUserId || undefined } });
    return {
      logs: res.data?.logs ?? [],
      total: res.data?.total ?? 0,
      page: res.data?.page ?? page,
      limit: res.data?.limit ?? limit,
    };
  },

  /** Step 191 own permissions/requests. */
  myPermissions: async () => (await api.get('/users/me/permissions')).data?.data,
  myPermissionRequests: async () =>
    asArray((await api.get('/users/me/permission-requests')).data),

  /** User picker for assignment (admin users list, search). */
  searchUsers: async (search?: string) => {
    const res = await api.get('/admin/users', { params: { search: search || undefined, perPage: 20 } });
    return res.data?.data ?? [];
  },
};

// Back-compat aliases for older imports.
export const permissionService = {
  getPermissions: roleService.getPermissions,
  updateRolePermissions: roleService.updateRolePermissions,
  getPermissionRequests: roleService.listPermissionRequests,
  approvePermissionRequest: roleService.approvePermissionRequest,
  rejectPermissionRequest: roleService.rejectPermissionRequest,
};
