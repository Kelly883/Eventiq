import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { showToast, showToastWithAction } from '../../../lib/api';
import { friendlyErrorMessage, errorStatus } from '../../../lib/friendlyError';
import { roleService } from '../services/roleService';
import { useAdminRoleStore, useAdminAuditLogStore } from '../store/rolesStores';

const ROLE_BADGE = {
  admin: 'bg-red-100 text-red-800',
  superadmin: 'bg-red-100 text-red-800',
  organizer: 'bg-blue-100 text-blue-800',
  attendee: 'bg-green-100 text-green-800',
  support: 'bg-orange-100 text-orange-800',
};

const errText = (e, fallback) => friendlyErrorMessage(e, fallback);

/**
 * Step 191 admin user table: real users from GET /admin/users/list
 * (search + role filter, server pagination), bulk role assignment via
 * POST /admin/roles/assign (maker-checker still applies server-side
 * for privileged grants/demotions), expandable direct-permission
 * toggles via POST /admin/permissions/update, and the audit timeline
 * from GET /admin/audit-log/list. Permission count/toggles are DIRECT
 * grants only — role-derived permissions are managed on the role.
 */
const UserRoleTable = ({ roles = [], allPermissions = [], currentUserId = null }) => {
  const navigate = useNavigate();
  // PRD 219: list/selection/filter/audit state lives in Zustand stores
  // (survives navigation); this component renders + orchestrates toasts.
  const users = useAdminRoleStore((s) => s.users);
  const total = useAdminRoleStore((s) => s.total);
  const page = useAdminRoleStore((s) => s.page);
  const search = useAdminRoleStore((s) => s.search);
  const roleFilter = useAdminRoleStore((s) => s.roleFilter);
  const permissionStatus = useAdminRoleStore((s) => s.permissionStatus);
  const loading = useAdminRoleStore((s) => s.loading);
  const selectedIds = useAdminRoleStore((s) => s.selectedIds);
  const selected = new Set(selectedIds);
  const auditOpen = useAdminAuditLogStore((s) => s.open);
  const auditLogs = useAdminAuditLogStore((s) => s.logs);
  const auditTotal = useAdminAuditLogStore((s) => s.total);
  const auditLoadingMore = useAdminAuditLogStore((s) => s.loadingMore);
  const auditActionFilter = useAdminAuditLogStore((s) => s.actionFilter);
  const [error, setError] = useState(null);
  const [auditError, setAuditError] = useState(null);
  const [bulkRoleId, setBulkRoleId] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [pendingToggle, setPendingToggle] = useState(null);
  const [toggleReason, setToggleReason] = useState('');
  const [busy, setBusy] = useState(false);
  const loadSeqRef = useRef(0);
  const usersRef = useRef([]);
  usersRef.current = users;
  const lastGoodRef = useRef({ roleFilter: '', page: 1 });
  const [bulkError, setBulkError] = useState('');
  const [toggleError, setToggleError] = useState('');
  const setSelected = (next) => useAdminRoleStore.getState().setSelectedIds(
    [...(typeof next === 'function' ? next(new Set(selectedIds)) : next)],
  );

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      await useAdminRoleStore.getState().loadUsers();
      if (seq !== loadSeqRef.current) return;
      setError(null);
      lastGoodRef.current = { roleFilter, page };
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      const message = errText(e, 'Failed to load users. Please try again.');
      setError(message);
      if (usersRef.current.length > 0) {
        showToast('Could not load users', message, 'error');
        const store = useAdminRoleStore.getState();
        if (roleFilter !== lastGoodRef.current.roleFilter) store.setRoleFilter(lastGoodRef.current.roleFilter);
        if (page !== lastGoodRef.current.page) store.setPage(lastGoodRef.current.page);
      }
    }
  }, [search, roleFilter, permissionStatus, page]);

  // Selection is scoped to the visible list: changing search, role
  // filter or page clears it, so a bulk role change can never silently
  // include users the admin can no longer see.
  const changeSearch = (value) => useAdminRoleStore.getState().setSearch(value);
  const changeRoleFilter = (value) => useAdminRoleStore.getState().setRoleFilter(value);
  const changePermissionStatus = (value) => useAdminRoleStore.getState().setPermissionStatus(value);
  const changePage = (next) => useAdminRoleStore.getState().setPage(next);
  const invalidateAudit = () => { useAdminAuditLogStore.getState().invalidate(); setAuditError(null); };

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const selectable = users.filter((u) => u.id !== currentUserId);
  const allSelected = selectable.length > 0 && selectable.every((u) => selected.has(u.id));

  const toggleSelect = (id) => useAdminRoleStore.getState().toggleSelect(id);

  const bulkRole = roles.find((r) => String(r.id) === String(bulkRoleId));
  // Server requires a recorded reason when the role carries a
  // high-risk permission (indirect grant policy); mirror that here
  // instead of letting the confirm fail with a 400.
  const bulkRoleHighRisk = Boolean(bulkRole?.permissions?.some((name) => {
    const perm = allPermissions.find((p) => p.name === name);
    return perm?.riskLevel === 'high'
      || ['audit.view_restricted', 'admin-access'].includes(String(name).toLowerCase());
  }));

  const runBulkAssign = async () => {
    if (busy) return;
    setBusy(true);
    setBulkError('');
    try {
      const result = await roleService.assignRole({
        userIds: [...selected], roleId: Number(bulkRoleId), reason: bulkReason.trim(),
        // Bulk assign runs only from its confirm modal + reason.
        confirmHighRisk: true,
      });
      showToast(
        result.requiresSecondApproval ? 'Approval requested' : 'Roles updated',
        result.requiresSecondApproval
          ? 'A second admin must approve this privileged role change.'
          : `Role assigned to ${result.updated} user(s). Their sessions were invalidated.`,
        'success',
      );
      const assignedIds = [...selected];
      setSelected(new Set());
      invalidateAudit();
      setConfirmBulk(false);
      setBulkReason('');
      if (!result.requiresSecondApproval && bulkRole) {
        // PRD 219: update affected rows in the store, no full refetch.
        useAdminRoleStore.getState().applyRoleToUsers(assignedIds, { id: bulkRole.id, name: bulkRole.name });
      } else {
        await load();
      }
    } catch (e) {
      if (errorStatus(e) === 403) {
        setConfirmBulk(false);
        navigate('/settings/permissions', {
          replace: true,
          state: { message: 'Access Denied. Your admin access has been revoked', messageType: 'error' },
        });
        return;
      }
      // Modal stays open with the error; Confirm assignment is Retry.
      const message = errText(e, 'Could not assign role. Please try again.');
      setBulkError(message);
      showToast('Assignment failed', message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const runToggle = async () => {
    if (!pendingToggle || busy) return;
    const { user, permission, action } = pendingToggle;
    setBusy(true);
    setToggleError('');
    try {
      await roleService.updateUserPermissions({
        userId: user.id,
        permissionIds: [permission.id],
        action,
        reason: toggleReason.trim(),
        confirmHighRisk: permission.riskLevel === 'high',
      });
      showToast('Permission updated',
        `${permission.name} ${action === 'grant' ? 'granted to' : 'revoked from'} ${user.email}.`,
        'success');
      setPendingToggle(null);
      invalidateAudit();
      setToggleReason('');
      await load();
    } catch (e) {
      const raw = e?.response?.data?.message ?? '';
      const message = permission.riskLevel === 'high' && /confirm/i.test(raw)
        ? 'This is a high-risk permission — confirm to proceed'
        : errText(e, 'Could not update permission. Please try again.');
      setToggleError(message);
      showToastWithAction('Permission change failed', message, 'error', 'Retry',
        () => { void runToggle(); });
    } finally {
      setBusy(false);
    }
  };

  const fetchAuditFirstPage = async () => {
    try {
      await useAdminAuditLogStore.getState().loadFirstPage();
      setAuditError(null);
    } catch (e) {
      setAuditError(`Failed to load audit log. ${errText(e, 'Please try again.')}`);
      showToast('Failed to load audit log', 'The rest of this page is unaffected.', 'error');
    }
  };

  const openAudit = async () => {
    const opening = !auditOpen;
    useAdminAuditLogStore.getState().setOpen(opening);
    if (!opening || auditLogs !== null) return;
    await fetchAuditFirstPage();
  };

  const loadMoreAudit = async () => {
    try {
      await useAdminAuditLogStore.getState().loadMore();
    } catch (e) {
      setAuditError(errText(e, 'Failed to load more audit entries.'));
      showToast('Could not load more audit entries', 'Already-loaded entries are still shown.', 'error');
    }
  };

  const changeAuditAction = async (value) => {
    useAdminAuditLogStore.getState().setActionFilter(value);
    await fetchAuditFirstPage();
  };

  return (
    <section className="spa-card" style={{ padding: '20px', marginBottom: '24px' }}
      aria-labelledby="user-roles-heading">
      <h2 id="user-roles-heading" className="text-lg font-semibold text-gray-900">
        Users &amp; direct permissions
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        Permission counts are direct grants; role-derived permissions are edited on the role above.
        You cannot change your own role or permissions.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <input
          type="search" aria-label="Search users by name or email"
          placeholder="Search name or email…"
          className="min-h-[44px] min-w-[min(200px,100%)] flex-1 border rounded px-3 py-2 text-sm"
          value={search}
          onChange={(e) => changeSearch(e.target.value)}
        />
        <select aria-label="Filter by role" className="min-h-[44px] max-w-full border rounded px-3 py-2 text-sm bg-white"
          value={roleFilter}
          onChange={(e) => changeRoleFilter(e.target.value)}>
          <option value="">All roles</option>
          {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
        </select>
        <select aria-label="Filter by permission status" className="min-h-[44px] max-w-full border rounded px-3 py-2 text-sm bg-white"
          value={permissionStatus}
          onChange={(e) => changePermissionStatus(e.target.value)}>
          <option value="">Any permissions</option>
          <option value="direct">Has direct permissions</option>
          <option value="none">No direct permissions</option>
        </select>
      </div>

      {error && users.length > 0 && (
        <div role="alert" className="mt-4 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {error && users.length === 0 ? (
        <div role="alert" className="mt-4 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : loading && users.length === 0 ? (
        <div className="mt-4 space-y-2" aria-label="Loading users">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded bg-slate-100" />
          ))}
        </div>
      ) : users.length === 0 ? (
        <div className="mt-4 text-sm text-gray-600">
          No users found.{' '}
          <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline"
            onClick={() => { changeSearch(''); changeRoleFilter(''); changePermissionStatus(''); }}>
            Reset filters
          </button>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="spa-table w-full min-w-[640px]">
            <thead>
              <tr>
                <th>
                  <input type="checkbox" aria-label="Select all visible users"
                    checked={allSelected}
                    onChange={(e) => setSelected(e.target.checked
                      ? new Set(selectable.map((u) => u.id)) : new Set())} />
                </th>
                <th>User</th><th>Role</th><th>Direct permissions</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const roleName = u.role?.name ?? '—';
                const directIds = new Set((u.permissions ?? []).map((p) => p.id));
                return (
                  <React.Fragment key={u.id}>
                    <tr>
                      <td>
                        <input type="checkbox" aria-label={`Select ${u.email}`}
                          disabled={u.id === currentUserId}
                          title={u.id === currentUserId ? 'You cannot change your own role' : ''}
                          checked={selected.has(u.id)}
                          onChange={() => toggleSelect(u.id)} />
                      </td>
                      <td>
                        <div className="font-medium text-gray-900">{u.name}</div>
                        <div className="text-xs text-gray-500">{u.email}</div>
                      </td>
                      <td>
                        <span className={`inline-flex rounded px-2 py-0.5 text-xs font-semibold ${ROLE_BADGE[roleName] ?? 'bg-slate-100 text-slate-700'}`}>
                          {roleName}
                        </span>
                      </td>
                      <td>{u.permissionCount ?? directIds.size}</td>
                      <td>
                        <button type="button"
                          aria-expanded={expandedId === u.id}
                          aria-label={`Permissions for ${u.email}`}
                          className="min-h-[44px] inline-flex items-center justify-center px-2.5 py-1 rounded bg-white border text-sm text-gray-900 hover:bg-gray-50"
                          onClick={() => setExpandedId(expandedId === u.id ? null : u.id)}>
                          {expandedId === u.id ? 'Hide' : 'Permissions'}
                        </button>
                      </td>
                    </tr>
                    {expandedId === u.id && (
                      <tr>
                        <td colSpan={5}>
                          {allPermissions.length === 0 ? (
                            <p className="text-sm text-gray-500">
                              No permissions are defined on the platform yet.
                            </p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 py-2">
                              {allPermissions.map((perm) => {
                                const granted = directIds.has(perm.id);
                                return (
                                  <label key={perm.id} className="flex items-center gap-2 text-sm text-gray-700">
                                    <input type="checkbox"
                                      aria-label={`${perm.name} for ${u.email}`}
                                      checked={granted}
                                      disabled={u.id === currentUserId || busy}
                                      onChange={() => setPendingToggle({
                                        user: u, permission: perm,
                                        action: granted ? 'revoke' : 'grant',
                                      })} />
                                    <span>
                                      {perm.name}
                                      {perm.riskLevel === 'high' && (
                                        <span className="ml-1 text-xs font-semibold text-red-700">high risk</span>
                                      )}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600">
            <span>{total} user{total === 1 ? '' : 's'} · page {page}</span>
            <span className="flex gap-2">
              <button type="button" disabled={page <= 1 || loading}
                className="min-h-[44px] inline-flex items-center justify-center px-2.5 py-1 rounded border bg-white disabled:opacity-50"
                onClick={() => changePage(Math.max(1, page - 1))}>Previous</button>
              <button type="button" disabled={loading || page * 20 >= total}
                className="min-h-[44px] inline-flex items-center justify-center px-2.5 py-1 rounded border bg-white disabled:opacity-50"
                onClick={() => changePage(page + 1)}>Next</button>
            </span>
          </div>
        </div>
      )}

      {selected.size > 0 && (
        <div className="mt-4 flex flex-wrap items-end gap-2 rounded border border-slate-200 bg-slate-50 p-3">
          <label className="text-sm text-gray-700">
            Bulk assign role
            <select aria-label="Bulk assign role"
              className="min-h-[44px] mt-1 block border rounded px-3 py-2 text-sm bg-white"
              value={bulkRoleId} onChange={(e) => setBulkRoleId(e.target.value)}>
              <option value="">Select a role…</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label className="min-w-[min(180px,100%)] flex-1 text-sm text-gray-700">
            Reason ({bulkRoleHighRisk ? 'required — high-risk role' : 'optional'}, audited)
            <input className="min-h-[44px] mt-1 block w-full border rounded px-3 py-2 text-sm"
              value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} />
          </label>
          <button type="button" disabled={!bulkRoleId || busy || (bulkRoleHighRisk && !bulkReason.trim())}
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-2 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
            onClick={() => { setBulkError(''); setConfirmBulk(true); }}>
            Apply to {selected.size} user{selected.size === 1 ? '' : 's'}
          </button>
        </div>
      )}

      {confirmBulk && bulkRole && (
        <div role="alertdialog" aria-label="Confirm bulk role assignment"
          className="mt-4 rounded border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>
            Assign <strong>{bulkRole.name}</strong> to {selected.size} user
            {selected.size === 1 ? '' : 's'}? Their current role is replaced and their
            sessions are invalidated. Privileged grants/demotions need second-admin approval.
          </p>
          {bulkError && <p role="alert" className="mt-2 font-medium text-red-700">{bulkError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy}
              className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
              onClick={() => void runBulkAssign()}>
              {bulkError ? 'Retry assignment' : 'Confirm assignment'}
            </button>
            <button type="button" disabled={busy}
              className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-sm"
              onClick={() => setConfirmBulk(false)}>Cancel</button>
          </div>
        </div>
      )}

      {pendingToggle && (
        <div role="alertdialog" aria-label="Confirm permission change"
          className="mt-4 rounded border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>
            {pendingToggle.action === 'grant' ? 'Grant' : 'Revoke'}{' '}
            <strong>{pendingToggle.permission.name}</strong>{' '}
            {pendingToggle.action === 'grant' ? 'to' : 'from'}{' '}
            {pendingToggle.user.email}?
            {pendingToggle.permission.riskLevel === 'high'
              && ' This is a high-risk permission — confirm to proceed. A reason is required and only a superadmin can grant it.'}
            {' '}Their sessions will be invalidated.
          </p>
          <label className="mt-2 block text-sm text-gray-700">
            Reason{pendingToggle.permission.riskLevel === 'high' ? ' (required)' : ' (optional)'}
            <input className="min-h-[44px] mt-1 block w-full border rounded px-3 py-2 text-sm bg-white"
              value={toggleReason} onChange={(e) => setToggleReason(e.target.value)} />
          </label>
          {toggleError && <p role="alert" className="mt-2 font-medium text-red-700">{toggleError}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button"
              disabled={busy || (pendingToggle.permission.riskLevel === 'high' && !toggleReason.trim())}
              className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
              onClick={() => void runToggle()}>
              Confirm permission change
            </button>
            <button type="button" disabled={busy}
              className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-sm"
              onClick={() => setPendingToggle(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="mt-6 border-t border-slate-100 pt-4">
        <button type="button" aria-expanded={auditOpen}
          className="min-h-[44px] inline-flex items-center justify-center text-sm font-semibold text-gray-900"
          onClick={() => void openAudit()}>
          {auditOpen ? '▾' : '▸'} Audit log (recent role/permission changes)
        </button>
        {auditOpen && (
          <div className="mt-2">
            <label className="text-sm text-gray-700">
              Filter by action{' '}
              <input aria-label="Filter audit log by action"
                className="min-h-[44px] border rounded px-2 py-1 text-sm"
                placeholder="e.g. role_assigned"
                defaultValue={auditActionFilter}
                onKeyDown={(e) => { if (e.key === 'Enter') void changeAuditAction(e.target.value.trim()); }} />
            </label>
          </div>
        )}
        {auditOpen && (
          auditError && auditLogs === null ? (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {auditError}{' '}
              <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline"
                onClick={() => void fetchAuditFirstPage()}>
                Retry
              </button>
            </p>
          ) : auditLogs === null ? (
            <p className="mt-2 text-sm text-gray-500">Loading audit log…</p>
          ) : auditLogs.length === 0 ? (
            <p className="mt-2 text-sm text-gray-500">No changes recorded yet.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm text-gray-700">
              {auditLogs.map((log) => (
                <li key={log.id}>
                  <span className="font-medium">{log.action}</span>
                  {log.targetUser?.name ? ` · ${log.targetUser.name}` : ''}
                  {log.admin?.name ? ` · by ${log.admin.name}` : ''}
                  {log.createdAt ? ` · ${new Date(log.createdAt).toLocaleString()}` : ''}
                  {log.reason ? ` · “${log.reason}”` : ''}
                </li>
              ))}
            </ul>
          )
        )}
        {auditOpen && auditLogs && auditLogs.length < auditTotal && (
          <button type="button" disabled={auditLoadingMore}
            className="min-h-[44px] inline-flex items-center justify-center mt-2 text-sm font-semibold text-indigo-600 underline disabled:opacity-50"
            onClick={() => void loadMoreAudit()}>
            {auditLoadingMore ? 'Loading…' : `Load more (${auditLogs.length} of ${auditTotal})`}
          </button>
        )}
        {auditOpen && auditError && auditLogs && (
          <p role="alert" className="mt-2 text-sm text-red-700">{auditError}</p>
        )}
      </div>
    </section>
  );
};

export default UserRoleTable;
