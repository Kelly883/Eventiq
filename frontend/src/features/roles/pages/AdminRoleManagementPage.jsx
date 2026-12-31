import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { friendlyErrorMessage, errorStatus } from '../../../lib/friendlyError';
import { LoadingSpinner } from '../../common';
import { useAuthContext } from '../../auth/context/AuthContext';
import { isSuperAdminUser } from '../../../lib/authRoles';
import { roleService } from '../services/roleService';
import { ApprovalsInbox } from '../components/ApprovalsInbox';
import UserRoleTable from '../components/UserRoleTable';
import { ConfirmDialog } from '../../admin/components/common/ConfirmDialog';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';
import '../../../styles/shared-pages.css';

const errText = (e, fallback) => friendlyErrorMessage(e, fallback);

const ROLE_NAME_RE = /^[a-z][a-z0-9_-]*$/;

/**
 * Role management. Viewing is open to admins; creating/editing roles,
 * changing role permissions and assigning roles are superadmin-only
 * (mirrors backend isSuperAdmin: superadmin role or the
 * superadmin role). Granting the admin role itself
 * always goes through maker-checker: a second admin approves it in
 * the approvals inbox below / at /admin/approvals.
 */
const AdminRoleManagementPage = () => {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const loadedOnceRef = useRef(false);
  const isSuperAdmin = isSuperAdminUser(user);
  const [roles, setRoles] = useState([]);
  const [permissions, setPermissions] = useState([]);
  const [permissionsError, setPermissionsError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [newRole, setNewRole] = useState({ name: '', description: '' });
  const [editing, setEditing] = useState(null); // role being edited
  const [editForm, setEditForm] = useState({ name: '', description: '' });
  const [editPermissionIds, setEditPermissionIds] = useState([]);
  const [assign, setAssign] = useState({ search: '', user: null, roleId: '', reason: '' });
  const [userResults, setUserResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [confirm, setConfirm] = useState(null); // {kind, ...}
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const withTimeout = (promise) => Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(
          () => reject(new Error('Request timed out. Check your connection and retry.')), 15000)),
      ]);
      // A permissions load failure must not look like "no permissions
      // defined": editing a role then would save an empty permission
      // set and wipe the role. Surface it and block role editing.
      const [rolesData, permissionsResult] = await Promise.all([
        withTimeout(roleService.getRoles()),
        withTimeout(roleService.getPermissions()).then(
          (data) => ({ data }),
          (err) => ({ err }),
        ),
      ]);
      setRoles(rolesData);
      if (permissionsResult.err) {
        setPermissions([]);
        setPermissionsError(errText(permissionsResult.err, 'Could not load permissions. Role editing is disabled until they load.'));
      } else {
        setPermissions(permissionsResult.data);
        setPermissionsError('');
      }
      setError(null);
      loadedOnceRef.current = true;
    } catch (err) {
      const status = errorStatus(err);
      if (status === 401) {
        showToast('Session expired', 'Please log in again to continue.', 'warning');
      } else if (status === 403) {
        // Demoted mid-session (or never an admin): leave the admin page
        // for the user's own permissions page with an explanation.
        navigate('/settings/permissions', {
          replace: true,
          state: {
            message: loadedOnceRef.current
              ? 'Your admin access has been revoked'
              : 'Access Denied. You do not have admin permissions.',
            messageType: 'error',
          },
        });
        return;
      }
      setError(errText(err, 'Failed to load roles. Please try again later.'));
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  const startEdit = (role) => {
    setEditing(role);
    setEditForm({ name: role.name, description: role.description ?? '' });
    setEditPermissionIds(
      permissions.filter((p) => role.permissions.includes(p.name)).map((p) => p.id),
    );
    setActionError('');
  };

  const [searchedUsers, setSearchedUsers] = useState(false);
  const searchUsers = async () => {
    if (searching || !assign.search.trim()) return;
    setSearching(true);
    try {
      setUserResults(await roleService.searchUsers(assign.search.trim()));
      setSearchedUsers(true);
    } catch (e) {
      showToast('Search failed', errText(e, 'Could not search users.'), 'error');
    } finally {
      setSearching(false);
    }
  };

  const runConfirm = async (reason) => {
    if (!confirm) return;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      if (confirm.kind === 'create') {
        await roleService.createRole(newRole);
        setNewRole({ name: '', description: '' });
        setNotice(`Role "${newRole.name}" created.`);
      } else if (confirm.kind === 'edit') {
        await roleService.updateRole(editing.id, editForm);
        await roleService.updateRolePermissions(editing.id, editPermissionIds);
        setNotice(`Role "${editForm.name}" updated.`);
        setEditing(null);
      } else if (confirm.kind === 'delete') {
        const result = await roleService.deleteRole(confirm.role.id);
        setNotice(
          result?.requires_second_approval
            ? `Role deletion requested for "${confirm.role.name}" — a second admin must approve it in Pending Approvals before the role is deleted.`
            : `Role "${confirm.role.name}" deleted.`,
        );
        if (editing?.id === confirm.role.id) setEditing(null);
      } else if (confirm.kind === 'assign') {
        const result = await roleService.assignRole({
          userIds: [assign.user.id],
          roleId: assign.roleId,
          reason: reason || assign.reason,
          // This runs only from the confirm dialog (reason required).
          confirmHighRisk: true,
        });
        setNotice(
          result.requiresSecondApproval
            ? 'Admin role assignment requested — a second admin must approve it in Pending Approvals before it takes effect.'
            : `Role assigned to ${assign.user.email}. Their sessions were invalidated; they must sign in again.`,
        );
        // PRD 245: success toast with the count of updated users (the
        // bulk table already toasts this way; single assign only had
        // the inline notice).
        showToast(
          result.requiresSecondApproval ? 'Approval requested' : 'Roles updated',
          result.requiresSecondApproval
            ? 'A second admin must approve before the admin role takes effect.'
            : 'Role assigned to 1 user. Their sessions were invalidated.',
          'success',
        );
        setAssign({ search: '', user: null, roleId: '', reason: '' });
        setUserResults([]);
      }
      setConfirm(null);
      await load();
    } catch (e) {
      const status = errorStatus(e);
      if (status === 403) {
        setConfirm(null);
        navigate('/settings/permissions', {
          replace: true,
          state: { message: 'Access Denied. Your admin access has been revoked', messageType: 'error' },
        });
        return;
      }
      // ConfirmDialog stays open with this error: its confirm button is
      // the Retry. 429 gets the exact rate-limit wording via errText.
      setActionError(errText(e, 'Action failed. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingSpinner message="Loading roles..." />;

  if (error && roles.length === 0) {
    return (
      <div className="spa-page">
        <div className="spa-container" style={{ maxWidth: '768px' }}>
          <div className="spa-card" style={{ padding: '24px', textAlign: 'center', background: '#fef2f2', borderColor: '#fecaca' }}>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#991b1b', marginBottom: '8px' }}>
              Something went wrong
            </h2>
            <p style={{ color: '#b91c1c' }}>{error}</p>
            <button type="button" onClick={() => void load()} className="spa-btn" style={{ background: '#dc2626', color: '#fff', marginTop: '16px' }}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const assignRole = roles.find((r) => String(r.id) === String(assign.roleId));
  const newRoleNameInvalid = newRole.name !== '' && !ROLE_NAME_RE.test(newRole.name);

  const confirmCopy = () => {
    if (!confirm) return {};
    switch (confirm.kind) {
      case 'create':
        return {
          title: `Create role "${newRole.name}"?`,
          description: 'The role starts with no permissions. Assign permissions after creating it.',
          confirmLabel: 'Create role',
        };
      case 'edit':
        return {
          title: `Save changes to "${editing?.name}"?`,
          description:
            'Name, description and the selected permissions will be applied to every user with this role immediately.',
          confirmLabel: 'Save role',
        };
      case 'delete':
        return {
          title: `Delete role "${confirm.role.name}"?`,
          description: `This permanently deletes the role and detaches it from ${confirm.role.usersCount} user(s). Users keep their accounts but lose this role's permissions. A second admin must approve before the deletion takes effect.`,
          confirmLabel: 'Delete role',
          destructive: true,
        };
      case 'assign':
        return {
          title: `Assign ${assignRole?.name ?? 'role'} to ${assign.user?.email}?`,
          description:
            assignRole?.name === 'admin'
              ? 'Granting admin requires a second admin to approve (maker-checker). This creates a pending request; the role is not applied until approved. You cannot assign roles to yourself.'
              : `This replaces the user's current role and invalidates their sessions — they will need to sign in again. The reason is recorded in the audit log.`,
          confirmLabel: assignRole?.name === 'admin' ? 'Request approval' : 'Assign role',
          requireReason: true,
        };
      default:
        return {};
    }
  };

  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '1024px' }}>
        <AdminPageHeader
          icon="🛡️"
          title="Role Management"
          subtitle="Manage user roles and permissions across the platform."
          actions={(
            <>
              <Link to="/admin/approvals" className="spa-btn spa-btn--secondary">Pending approvals</Link>
              <Link to="/settings/permissions" className="spa-btn spa-btn--secondary">← Back to Permissions</Link>
            </>
          )}
        />

        {!isSuperAdmin && (
          <div className="spa-alert spa-alert--warning" role="note" style={{ marginBottom: '16px' }}>
            You have read-only access to roles. Creating, editing, deleting and assigning roles
            requires a superadmin.
            You can still approve or reject pending requests below as the second admin.
          </div>
        )}
        {notice && <div className="spa-alert spa-alert--success" role="status" style={{ marginBottom: '16px' }}>{notice}</div>}
        {permissionsError && (
          <div className="spa-alert spa-alert--error" role="alert" style={{ marginBottom: '16px' }}>
            {permissionsError}{' '}
            <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline" onClick={() => void load()}>Retry</button>
          </div>
        )}
        {error && <div className="spa-alert spa-alert--error" role="alert" style={{ marginBottom: '16px' }}>{error}</div>}

        {roles.length === 0 ? (
          <div className="spa-card spa-empty">
            <h2 className="spa-empty__title">No roles configured</h2>
            <p className="spa-empty__text">
              No roles exist yet.{isSuperAdmin ? ' Create the first role below.' : ' A superadmin can create roles here.'}
            </p>
          </div>
        ) : (
          <div className="spa-card" style={{ overflow: 'hidden', padding: 0, marginBottom: '24px' }}>
            <div className="overflow-x-auto">
            <table className="spa-table min-w-[640px]">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Permissions</th>
                  <th>Users</th>
                  {isSuperAdmin && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {roles.map((role) => (
                  <tr key={role.id}>
                    <td>
                      <span style={{ fontWeight: 600, color: '#333' }}>{role.name}</span>
                      {role.isSystemRole && (
                        <span className="ml-2 text-xs text-gray-500 border border-gray-300 rounded px-1.5 py-0.5">system</span>
                      )}
                      {role.description && <div className="text-xs text-gray-500">{role.description}</div>}
                    </td>
                    <td style={{ color: '#666', fontSize: '14px' }}>
                      {role.permissions.length > 0 ? role.permissions.join(', ') : 'No permissions assigned'}
                    </td>
                    <td style={{ color: '#666', fontSize: '14px' }}>{role.usersCount}</td>
                    {isSuperAdmin && (
                      <td>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="min-h-[44px] inline-flex items-center justify-center px-2.5 py-1 rounded bg-white border text-sm text-gray-900 hover:bg-gray-50 disabled:opacity-50"
                            disabled={Boolean(role.isSystemRole) || Boolean(permissionsError)}
                            title={role.isSystemRole ? 'System roles cannot be modified' : permissionsError ? 'Permissions failed to load — retry before editing roles' : ''}
                            onClick={() => startEdit(role)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="min-h-[44px] inline-flex items-center justify-center px-2.5 py-1 rounded bg-white border border-red-300 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                            disabled={Boolean(role.isSystemRole)}
                            title={role.isSystemRole ? 'System roles cannot be deleted' : ''}
                            onClick={() => { setActionError(''); setConfirm({ kind: 'delete', role }); }}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}

        {isSuperAdmin && editing && (
          <section className="spa-card" style={{ padding: '20px', marginBottom: '24px' }} aria-labelledby="edit-role-heading">
            <h2 id="edit-role-heading" className="text-lg font-semibold text-gray-900">
              Edit role: {editing.name}
            </h2>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-sm text-gray-700">
                Name
                <input
                  className="min-h-[44px] mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                />
              </label>
              <label className="text-sm text-gray-700">
                Description
                <input
                  className="min-h-[44px] mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                />
              </label>
            </div>
            <fieldset className="mt-4">
              <legend className="text-sm font-medium text-gray-700">Permissions</legend>
              {permissions.length === 0 ? (
                <p className="mt-1 text-sm text-gray-500">No permissions are defined on the platform yet.</p>
              ) : (
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {permissions.map((permission) => (
                    <label key={permission.id} className="flex items-start gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={editPermissionIds.includes(permission.id)}
                        onChange={(e) =>
                          setEditPermissionIds((prev) =>
                            e.target.checked
                              ? [...prev, permission.id]
                              : prev.filter((id) => id !== permission.id),
                          )
                        }
                      />
                      <span>
                        {permission.name}
                        {permission.description && (
                          <span className="block text-xs text-gray-500">{permission.description}</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
                disabled={!ROLE_NAME_RE.test(editForm.name) || Boolean(permissionsError)}
                onClick={() => { setActionError(''); setConfirm({ kind: 'edit' }); }}
              >
                Save role
              </button>
              <button
                type="button"
                className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-sm text-gray-900"
                onClick={() => setEditing(null)}
              >
                Cancel editing
              </button>
            </div>
          </section>
        )}

        {isSuperAdmin && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6" style={{ marginBottom: '32px' }}>
            <section className="spa-card" style={{ padding: '20px' }} aria-labelledby="create-role-heading">
              <h2 id="create-role-heading" className="text-lg font-semibold text-gray-900">Create role</h2>
              <label className="mt-3 block text-sm text-gray-700">
                Name (lowercase letters, numbers, - and _)
                <input
                  className="min-h-[44px] mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={newRole.name}
                  placeholder="e.g. moderator"
                  aria-invalid={newRoleNameInvalid}
                  onChange={(e) => setNewRole({ ...newRole, name: e.target.value.trim().toLowerCase() })}
                />
              </label>
              {newRoleNameInvalid && (
                <p className="mt-1 text-sm text-red-700" role="alert">
                  Role names must start with a lowercase letter and contain only lowercase letters, numbers, - or _.
                </p>
              )}
              <label className="mt-3 block text-sm text-gray-700">
                Description
                <input
                  className="min-h-[44px] mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={newRole.description}
                  onChange={(e) => setNewRole({ ...newRole, description: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="min-h-[44px] inline-flex items-center justify-center mt-4 px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
                disabled={!ROLE_NAME_RE.test(newRole.name)}
                onClick={() => { setActionError(''); setConfirm({ kind: 'create' }); }}
              >
                Create role
              </button>
            </section>

            <section className="spa-card" style={{ padding: '20px' }} aria-labelledby="assign-role-heading">
              <h2 id="assign-role-heading" className="text-lg font-semibold text-gray-900">Assign role to user</h2>
              <div className="mt-3 flex gap-2">
                <input
                  className="min-h-[44px] min-w-0 flex-1 border rounded px-3 py-2 text-sm"
                  placeholder="Search user by name or email"
                  aria-label="Search user by name or email"
                  value={assign.search}
                  onChange={(e) => setAssign({ ...assign, search: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') void searchUsers(); }}
                />
                <button
                  type="button"
                  className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-sm text-gray-900 disabled:opacity-50"
                  disabled={searching || !assign.search.trim()}
                  onClick={() => void searchUsers()}
                >
                  {searching ? 'Searching…' : 'Search'}
                </button>
              </div>
              {searchedUsers && userResults.length === 0 && !searching && (
                <p className="mt-2 text-sm text-gray-500" role="status">No users match that search.</p>
              )}
              {userResults.length > 0 && (
                <ul className="mt-2 divide-y divide-gray-100 border border-gray-200 rounded">
                  {userResults.map((candidate) => (
                    <li key={candidate.id}>
                      <label className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50">
                        <input
                          type="radio"
                          name="assign-user"
                          checked={assign.user?.id === candidate.id}
                          onChange={() => setAssign({ ...assign, user: candidate })}
                        />
                        <span className="font-medium text-gray-900">{candidate.name}</span>
                        <span className="min-w-0 text-gray-500 [overflow-wrap:anywhere]">{candidate.email} · current role: {candidate.role ?? '—'}</span>
                        {candidate.id === user?.id && <span className="text-xs text-amber-700">(you — cannot assign to yourself)</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <label className="mt-3 block text-sm text-gray-700">
                New role
                <select
                  className="min-h-[44px] mt-1 w-full border rounded px-3 py-2 text-sm bg-white"
                  value={assign.roleId}
                  onChange={(e) => setAssign({ ...assign, roleId: e.target.value })}
                >
                  <option value="">Select a role…</option>
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}{role.name === 'admin' ? ' (requires second-admin approval)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="min-h-[44px] inline-flex items-center justify-center mt-4 px-3 py-1.5 rounded bg-gray-900 text-white text-sm disabled:opacity-50"
                disabled={!assign.user || !assign.roleId || assign.user.id === user?.id}
                onClick={() => { setActionError(''); setConfirm({ kind: 'assign' }); }}
              >
                Assign role
              </button>
            </section>
          </div>
        )}

        <UserRoleTable roles={roles} allPermissions={permissions} currentUserId={user?.id} />

        <ApprovalsInbox currentUserId={user?.id} />

        <ConfirmDialog
          open={Boolean(confirm)}
          {...confirmCopy()}
          reasonLabel={confirm?.kind === 'assign' ? 'Reason (recorded in the audit log)' : null}
          busy={busy}
          error={actionError}
          onConfirm={runConfirm}
          onCancel={() => setConfirm(null)}
        />
      </div>
    </div>
  );
};

export default AdminRoleManagementPage;
