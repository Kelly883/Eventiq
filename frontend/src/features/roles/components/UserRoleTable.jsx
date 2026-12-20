import React, { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '../../../lib/api';
import { roleService } from '../services/roleService';

const ROLE_BADGE = {
  admin: 'bg-red-100 text-red-800',
  superadmin: 'bg-red-100 text-red-800',
  organizer: 'bg-blue-100 text-blue-800',
  attendee: 'bg-green-100 text-green-800',
  support: 'bg-orange-100 text-orange-800',
};

const errText = (e, fallback) =>
  e?.response?.data?.errors
    ? Object.values(e.response.data.errors).flat()[0]
    : e?.response?.data?.message || e?.message || fallback;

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
  const [users, setUsers] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [bulkRoleId, setBulkRoleId] = useState('');
  const [bulkReason, setBulkReason] = useState('');
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [pendingToggle, setPendingToggle] = useState(null); // {user, permission, action}
  const [toggleReason, setToggleReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLogs, setAuditLogs] = useState(null);
  const [auditError, setAuditError] = useState(null);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoadingMore, setAuditLoadingMore] = useState(false);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    // Stale-response guard: a slow earlier search/filter response must
    // not overwrite the list for the current filters.
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const data = await roleService.listUsers({
        search: search.trim() || undefined,
        role: roleFilter || undefined,
        page, limit: 20,
      });
      if (seq !== loadSeqRef.current) return;
      setUsers(data.users);
      setTotal(data.total);
      setError(null);
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setUsers([]);
      setError(errText(e, 'Failed to load users.'));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [search, roleFilter, page]);

  // Selection is scoped to the visible list: changing search, role
  // filter or page clears it, so a bulk role change can never silently
  // include users the admin can no longer see.
  const changeSearch = (value) => { setSearch(value); setPage(1); setSelected(new Set()); };
  const changeRoleFilter = (value) => { setRoleFilter(value); setPage(1); setSelected(new Set()); };
  const changePage = (next) => { setPage(next); setSelected(new Set()); };
  const invalidateAudit = () => { setAuditLogs(null); setAuditError(null); setAuditTotal(0); };

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const selectable = users.filter((u) => u.id !== currentUserId);
  const allSelected = selectable.length > 0 && selectable.every((u) => selected.has(u.id));

  const toggleSelect = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const bulkRole = roles.find((r) => String(r.id) === String(bulkRoleId));

  const runBulkAssign = async () => {
    setBusy(true);
    try {
      const result = await roleService.assignRole({
        userIds: [...selected], roleId: Number(bulkRoleId), reason: bulkReason.trim(),
      });
      showToast(
        result.requiresSecondApproval ? 'Approval requested' : 'Roles updated',
        result.requiresSecondApproval
          ? 'A second admin must approve this privileged role change.'
          : `Role assigned to ${result.updated} user(s). Their sessions were invalidated.`,
        'success',
      );
      setSelected(new Set());
      invalidateAudit();
      setConfirmBulk(false);
      setBulkReason('');
      await load();
    } catch (e) {
      showToast('Assignment failed', errText(e, 'Could not assign role.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const runToggle = async () => {
    if (!pendingToggle) return;
    const { user, permission, action } = pendingToggle;
    setBusy(true);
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
      showToast('Permission change failed', errText(e, 'Could not update permission.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const fetchAuditFirstPage = async () => {
    try {
      const data = await roleService.listAuditLog({ page: 1, limit: 10 });
      setAuditLogs(data.logs);
      setAuditTotal(data.total);
      setAuditError(null);
    } catch (e) {
      setAuditError(errText(e, 'Failed to load audit log.'));
      setAuditLogs(null);
    }
  };

  const openAudit = async () => {
    const opening = !auditOpen;
    setAuditOpen(opening);
    if (!opening || auditLogs !== null) return;
    await fetchAuditFirstPage();
  };

  const loadMoreAudit = async () => {
    if (auditLoadingMore || !auditLogs) return;
    setAuditLoadingMore(true);
    try {
      const nextPage = Math.floor(auditLogs.length / 10) + 1;
      const data = await roleService.listAuditLog({ page: nextPage, limit: 10 });
      setAuditLogs((prev) => [...(prev ?? []), ...data.logs]);
      setAuditTotal(data.total);
    } catch (e) {
      setAuditError(errText(e, 'Failed to load more audit entries.'));
    } finally {
      setAuditLoadingMore(false);
    }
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
          className="flex-1 min-w-[200px] border rounded px-3 py-2 text-sm"
          value={search}
          onChange={(e) => changeSearch(e.target.value)}
        />
        <select aria-label="Filter by role" className="border rounded px-3 py-2 text-sm bg-white"
          value={roleFilter}
          onChange={(e) => changeRoleFilter(e.target.value)}>
          <option value="">All roles</option>
          {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
        </select>
      </div>

      {error ? (
        <div role="alert" className="mt-4 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void load()}>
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
          <button type="button" className="font-semibold underline"
            onClick={() => { changeSearch(''); changeRoleFilter(''); }}>
            Reset filters
          </button>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="spa-table w-full">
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
                          className="px-2.5 py-1 rounded bg-white border text-sm text-gray-900 hover:bg-gray-50"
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
          <div className="mt-3 flex items-center justify-between text-sm text-gray-600">
            <span>{total} user{total === 1 ? '' : 's'} · page {page}</span>
            <span className="flex gap-2">
              <button type="button" disabled={page <= 1 || loading}
                className="px-2.5 py-1 rounded border bg-white disabled:opacity-50"
                onClick={() => changePage(Math.max(1, page - 1))}>Previous</button>
              <button type="button" disabled={loading || page * 20 >= total}
                className="px-2.5 py-1 rounded border bg-white disabled:opacity-50"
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
              className="mt-1 block border rounded px-3 py-2 text-sm bg-white"
              value={bulkRoleId} onChange={(e) => setBulkRoleId(e.target.value)}>
              <option value="">Select a role…</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <label className="text-sm text-gray-700 flex-1 min-w-[180px]">
            Reason (optional, audited)
            <input className="mt-1 block w-full border rounded px-3 py-2 text-sm"
              value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} />
          </label>
          <button type="button" disabled={!bulkRoleId || busy}
            className="px-3 py-2 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
            onClick={() => setConfirmBulk(true)}>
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
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy}
              className="px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
              onClick={() => void runBulkAssign()}>
              Confirm assignment
            </button>
            <button type="button" disabled={busy}
              className="px-3 py-1.5 rounded bg-white border text-sm"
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
              && ' This is a high-risk permission — a reason is required and only a superadmin can grant it.'}
            {' '}Their sessions will be invalidated.
          </p>
          <label className="mt-2 block text-sm text-gray-700">
            Reason{pendingToggle.permission.riskLevel === 'high' ? ' (required)' : ' (optional)'}
            <input className="mt-1 block w-full border rounded px-3 py-2 text-sm bg-white"
              value={toggleReason} onChange={(e) => setToggleReason(e.target.value)} />
          </label>
          <div className="mt-3 flex gap-2">
            <button type="button"
              disabled={busy || (pendingToggle.permission.riskLevel === 'high' && !toggleReason.trim())}
              className="px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
              onClick={() => void runToggle()}>
              Confirm permission change
            </button>
            <button type="button" disabled={busy}
              className="px-3 py-1.5 rounded bg-white border text-sm"
              onClick={() => setPendingToggle(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div className="mt-6 border-t border-slate-100 pt-4">
        <button type="button" aria-expanded={auditOpen}
          className="text-sm font-semibold text-gray-900"
          onClick={() => void openAudit()}>
          {auditOpen ? '▾' : '▸'} Audit log (recent role/permission changes)
        </button>
        {auditOpen && (
          auditError && auditLogs === null ? (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {auditError}{' '}
              <button type="button" className="font-semibold underline"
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
            className="mt-2 text-sm font-semibold text-indigo-600 underline disabled:opacity-50"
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
