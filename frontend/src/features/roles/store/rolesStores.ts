import { create } from 'zustand';
import { roleService } from '../services/roleService';

/**
 * PRD step 219 — Zustand state for roles/permissions.
 * Three stores so each section loads independently and UI state
 * (filters, selection, expanded groups) survives navigation away/back
 * within the session. Server data is fetched through roleService;
 * stores own the state transitions, components render + call actions.
 * Auth-scoped: resetRolesStores() must run on logout (wired via
 * resetAuthScopedStores) so the next user inherits nothing.
 */

type AnyRecord = Record<string, any>;

/* 1. Admin role management (user list + selection + filters) */
interface AdminRoleStore {
  users: AnyRecord[];
  total: number;
  page: number;
  search: string;
  roleFilter: string;
  permissionStatus: string; // '' | 'direct' | 'none'
  sortOrder: 'asc' | 'desc';
  selectedIds: string[];
  loading: boolean;
  error: string | null;
  loadedOnce: boolean;
  setSearch: (v: string) => void;
  setRoleFilter: (v: string) => void;
  setPermissionStatus: (v: string) => void;
  setSortOrder: (v: 'asc' | 'desc') => void;
  setPage: (page: number) => void;
  toggleSelect: (id: string) => void;
  setSelectedIds: (ids: string[]) => void;
  clearSelection: () => void;
  loadUsers: () => Promise<void>;
  applyRoleToUsers: (ids: string[], role: AnyRecord) => void;
  resetStore: () => void;
}
const adminInitial = {
  users: [] as AnyRecord[], total: 0, page: 1, search: '', roleFilter: '',
  permissionStatus: '', sortOrder: 'asc' as const, selectedIds: [] as string[],
  loading: true, error: null as string | null, loadedOnce: false,
};
let adminSeq = 0;
export const useAdminRoleStore = create<AdminRoleStore>()((set, get) => ({
  ...adminInitial,
  // Changing any filter resets pagination + selection (bulk actions must
  // never include users the admin can no longer see).
  setSearch: (search) => set({ search, page: 1, selectedIds: [] }),
  setRoleFilter: (roleFilter) => set({ roleFilter, page: 1, selectedIds: [] }),
  setPermissionStatus: (permissionStatus) => set({ permissionStatus, page: 1, selectedIds: [] }),
  setSortOrder: (sortOrder) => set({ sortOrder, page: 1 }),
  setPage: (page) => set({ page, selectedIds: [] }),
  toggleSelect: (id) => set((s) => ({
    selectedIds: s.selectedIds.includes(id)
      ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id],
  })),
  setSelectedIds: (selectedIds) => set({ selectedIds }),
  clearSelection: () => set({ selectedIds: [] }),
  loadUsers: async () => {
    const seq = ++adminSeq;
    const { search, roleFilter, permissionStatus, sortOrder, page } = get();
    set({ loading: true });
    try {
      const data = await roleService.listUsers({
        search: search.trim() || undefined,
        role: roleFilter || undefined,
        permissionStatus: permissionStatus || undefined,
        sort: sortOrder === 'asc' ? 'asc' : undefined,
        page, limit: 20,
      } as any);
      if (seq !== adminSeq) return;
      set({ users: data.users, total: data.total, error: null, loadedOnce: true });
    } catch (e: any) {
      if (seq !== adminSeq) return;
      set({ error: e?.message ?? 'Failed to load users.' });
      throw e;
    } finally {
      if (seq === adminSeq) set({ loading: false });
    }
  },
  // After a successful (non-maker-checker) assignment, patch affected
  // rows in place instead of refetching the whole list.
  applyRoleToUsers: (ids, role) => set((s) => ({
    users: s.users.map((u) => (ids.includes(u.id) ? { ...u, role } : u)),
  })),
  resetStore: () => { adminSeq += 1; set({ ...adminInitial }); },
}));

/* 2. Admin audit log (independent load + filters + append pagination) */
interface AuditLogStore {
  logs: AnyRecord[] | null;
  total: number;
  page: number;
  actionFilter: string;
  targetUserId: string;
  sortOrder: 'desc' | 'asc';
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  setActionFilter: (v: string) => void;
  setTargetUserId: (v: string) => void;
  loadFirstPage: () => Promise<void>;
  loadMore: () => Promise<void>;
  invalidate: () => void;
  resetStore: () => void;
}
const auditInitial = {
  logs: null as AnyRecord[] | null, total: 0, page: 1, actionFilter: '',
  targetUserId: '', sortOrder: 'desc' as const, loading: false,
  loadingMore: false, error: null as string | null, open: false,
};
export const useAdminAuditLogStore = create<AuditLogStore>()((set, get) => ({
  ...auditInitial,
  setOpen: (open) => set({ open }),
  setActionFilter: (actionFilter) => set({ actionFilter, page: 1, logs: null }),
  setTargetUserId: (targetUserId) => set({ targetUserId, page: 1, logs: null }),
  loadFirstPage: async () => {
    const { actionFilter, targetUserId } = get();
    set({ loading: true });
    try {
      const data = await roleService.listAuditLog({
        page: 1, limit: 10,
        action: actionFilter || undefined,
        targetUserId: targetUserId || undefined,
      } as any);
      set({ logs: data.logs, total: data.total, page: 1, error: null });
    } catch (e: any) {
      set({ error: e?.message ?? 'Failed to load audit log.', logs: null });
      throw e;
    } finally { set({ loading: false }); }
  },
  loadMore: async () => {
    const { logs, page, loadingMore, actionFilter, targetUserId } = get();
    if (loadingMore || !logs) return;
    set({ loadingMore: true });
    try {
      const data = await roleService.listAuditLog({
        page: page + 1, limit: 10,
        action: actionFilter || undefined,
        targetUserId: targetUserId || undefined,
      } as any);
      set((s) => ({ logs: [...(s.logs ?? []), ...data.logs], total: data.total, page: page + 1 }));
    } catch (e: any) {
      set({ error: e?.message ?? 'Failed to load more audit entries.' });
      throw e;
    } finally { set({ loadingMore: false }); }
  },
  invalidate: () => set({ logs: null, error: null, total: 0, page: 1 }),
  resetStore: () => set({ ...auditInitial }),
}));

/* 3. Current user's permissions + own requests */
interface UserPermissionsStore {
  myPerms: AnyRecord | null;
  myRequests: AnyRecord[] | null;
  permsError: string | null;
  requestsError: string | null;
  loading: boolean;
  collapsedGroups: Record<string, boolean>;
  loadMine: (formatError?: (e: unknown) => string) => Promise<void>;
  addPendingRequest: (request: AnyRecord) => void;
  updateRequestStatus: (id: string, status: string) => void;
  toggleGroup: (group: string) => void;
  resetStore: () => void;
}
const userPermsInitial = {
  myPerms: null as AnyRecord | null, myRequests: null as AnyRecord[] | null,
  permsError: null as string | null, requestsError: null as string | null,
  loading: false, collapsedGroups: {} as Record<string, boolean>,
};
export const useUserPermissionsStore = create<UserPermissionsStore>()((set) => ({
  ...userPermsInitial,
  // Permissions and requests load independently: one failing must not
  // hide the other section.
  loadMine: async (formatError = () => 'Could not load. Please try again.') => {
    set({ loading: true });
    const [permsResult, requestsResult] = await Promise.allSettled([
      roleService.myPermissions(),
      roleService.myPermissionRequests(),
    ]);
    set({
      loading: false,
      ...(permsResult.status === 'fulfilled'
        ? { myPerms: permsResult.value, permsError: null }
        : { permsError: formatError(permsResult.reason) }),
      ...(requestsResult.status === 'fulfilled'
        ? { myRequests: requestsResult.value, requestsError: null }
        : { requestsError: formatError(requestsResult.reason) }),
    });
  },
  addPendingRequest: (request) => set((s) => ({
    myRequests: [request, ...(s.myRequests ?? [])],
  })),
  updateRequestStatus: (id, status) => set((s) => ({
    myRequests: (s.myRequests ?? []).map((r) => (String(r.id) === String(id) ? { ...r, status } : r)),
  })),
  toggleGroup: (group) => set((s) => ({
    collapsedGroups: { ...s.collapsedGroups, [group]: !s.collapsedGroups[group] },
  })),
  resetStore: () => set({ ...userPermsInitial }),
}));

export function resetRolesStores(): void {
  useAdminRoleStore.getState().resetStore();
  useAdminAuditLogStore.getState().resetStore();
  useUserPermissionsStore.getState().resetStore();
}
