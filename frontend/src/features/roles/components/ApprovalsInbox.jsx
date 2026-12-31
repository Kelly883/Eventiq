import React from 'react';
import { roleService } from '../services/roleService';
import { ConfirmDialog } from '../../admin/components/common/ConfirmDialog';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

const errText = (e, fallback) => friendlyErrorMessage(e, fallback);

const personLabel = (person) =>
  person ? person.name || person.email || person.id || 'Unknown' : 'Unknown';

const APPROVAL_TYPE_LABELS = {
  admin_account_create: 'Create administrator account',
  ticket_purge: 'Purge ticket',
  setting_change: 'Change platform setting',
  role_delete: 'Delete role',
  event_cancel: 'Cancel event with paid sales',
};

const approvalSummary = (approval) => {
  const payload = approval.payload ?? {};
  const bits = [];
  if (payload.email) bits.push(payload.email);
  if (payload.name) bits.push(payload.name);
  if (payload.setting_key || payload.settingKey) {
    bits.push(`${payload.setting_key ?? payload.settingKey} → ${JSON.stringify(payload.value ?? payload.setting_value ?? payload.settingValue)}`);
  }
  if (payload.role_name || payload.roleName) bits.push(payload.role_name ?? payload.roleName);
  if (payload.event_title || payload.eventTitle) bits.push(payload.event_title ?? payload.eventTitle);
  if (approval.targetType && approval.targetId) bits.push(`${approval.targetType} #${approval.targetId}`);
  return bits.join(' · ');
};

/**
 * Maker-checker approvals inbox: pending admin-role requests (a second
 * admin must approve; the requester cannot approve their own request)
 * and pending permission/access requests. Every decision goes through
 * a confirmation dialog; rejections require a reason for the audit log.
 */
export const ApprovalsInbox = ({ currentUserId }) => {
  const [roleRequests, setRoleRequests] = React.useState([]);
  const [roleTotal, setRoleTotal] = React.useState(0);
  const [rolePage, setRolePage] = React.useState(1);
  const [permissionRequests, setPermissionRequests] = React.useState([]);
  const [approvals, setApprovals] = React.useState([]);
  const [approvalsTotal, setApprovalsTotal] = React.useState(0);
  const [approvalsPage, setApprovalsPage] = React.useState(1);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [action, setAction] = React.useState(null); // {kind, decision, request}
  const [busy, setBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState('');
  const perPage = 20;

  const load = React.useCallback(async () => {
    setError('');
    const [rolesResult, permissionsResult, approvalsResult] = await Promise.allSettled([
      roleService.listRoleRequests({ page: rolePage, limit: perPage }),
      roleService.listPermissionRequests(),
      roleService.listApprovals({ page: approvalsPage, perPage }),
    ]);
    if (rolesResult.status === 'fulfilled') {
      setRoleRequests(rolesResult.value.requests);
      setRoleTotal(rolesResult.value.total);
    }
    if (permissionsResult.status === 'fulfilled') {
      setPermissionRequests(permissionsResult.value.filter((r) => r.status === 'pending'));
    }
    if (approvalsResult.status === 'fulfilled') {
      setApprovals(approvalsResult.value.approvals);
      setApprovalsTotal(approvalsResult.value.total);
    }
    const failures = [rolesResult, permissionsResult, approvalsResult].filter((r) => r.status === 'rejected');
    if (failures.length === 3) {
      setError(errText(failures[0].reason, 'Failed to load pending approvals.'));
    } else if (failures.length > 0) {
      setError(`Some approvals could not be loaded: ${errText(failures[0].reason, 'request failed')}`);
    }
    setLoading(false);
  }, [rolePage, approvalsPage]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const confirm = async (reason) => {
    if (!action) return;
    setBusy(true);
    setActionError('');
    try {
      const { kind, decision, request } = action;
      if (kind === 'role') {
        if (decision === 'approve') await roleService.approveRoleRequest(request.id, reason);
        else await roleService.rejectRoleRequest(request.id, reason);
      } else if (kind === 'approval') {
        if (decision === 'approve') await roleService.approveApproval(request.id);
        else await roleService.rejectApproval(request.id, reason);
      } else if (decision === 'approve') {
        await roleService.approvePermissionRequest(request.id);
      } else {
        await roleService.rejectPermissionRequest(request.id, reason);
      }
      showToast(
        'Decision recorded',
        decision === 'approve' ? 'Request approved and applied.' : 'Request rejected.',
        'success',
      );
      setAction(null);
      await load();
    } catch (e) {
      setActionError(errText(e, 'Could not record the decision.'));
    } finally {
      setBusy(false);
    }
  };

  const describe = () => {
    if (!action) return '';
    const { kind, decision, request } = action;
    if (kind === 'role') {
      const target = personLabel(request.targetUser);
      const roleName = request.role?.name ?? 'admin';
      return decision === 'approve'
        ? `Grant the ${roleName} role to ${target}? Their existing sessions will be invalidated and they will need to sign in again. This decision is recorded in the audit log.`
        : `Reject the request to grant ${roleName} to ${target}? No role change will be made.`;
    }
    if (kind === 'approval') {
      const label = APPROVAL_TYPE_LABELS[request.type] ?? request.type;
      const summary = approvalSummary(request);
      return decision === 'approve'
        ? `Approve and execute: ${label}${summary ? ` (${summary})` : ''}? The action runs immediately and is recorded in the audit log.`
        : `Reject: ${label}${summary ? ` (${summary})` : ''}? The action will not be executed.`;
    }
    const target = personLabel(request.user);
    const permissionName = request.permission?.name ?? 'requested access';
    return decision === 'approve'
      ? `Approve ${permissionName} for ${target}?`
      : `Reject ${permissionName} for ${target}?`;
  };

  if (loading) return <div className="animate-pulse h-40 bg-gray-100 rounded" aria-busy="true" />;

  const lastPage = Math.max(1, Math.ceil(roleTotal / perPage));

  return (
    <section aria-labelledby="approvals-inbox-heading" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="approvals-inbox-heading" className="text-lg font-semibold text-gray-900">
          Pending approvals
        </h2>
        <button
          type="button"
          className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50"
          onClick={() => void load()}
        >
          Refresh
        </button>
      </div>
      {error && <div className="p-3 rounded bg-red-50 text-red-800 text-sm" role="alert">{error}</div>}

      <div className="bg-white shadow rounded-lg p-4">
        <h3 className="text-sm font-semibold text-gray-900">
          Destructive-action approvals (maker-checker)
        </h3>
        {approvals.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500">No pending destructive-action requests.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100">
            {approvals.map((approval) => {
              const ownRequest = currentUserId && approval.requesterId === currentUserId;
              const canDecide = approval.canApprove !== false && !ownRequest;
              return (
                <li key={approval.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                    <span className="font-medium text-gray-900">
                      {APPROVAL_TYPE_LABELS[approval.type] ?? approval.type}
                    </span>
                    {approvalSummary(approval) && (
                      <span className="text-gray-600"> — {approvalSummary(approval)}</span>
                    )}
                    <div className="text-xs text-gray-500 mt-0.5">
                      Requested by {personLabel(approval.requester)}
                      {approval.createdAt ? ` on ${new Date(approval.createdAt).toLocaleString()}` : ''}
                      {approval.expiresAt ? ` · expires ${new Date(approval.expiresAt).toLocaleString()}` : ''}
                      {approval.reason ? ` · “${approval.reason}”` : ''}
                    </div>
                    {ownRequest && (
                      <div className="text-xs text-amber-700 mt-0.5">
                        You requested this — a second admin must decide it.
                      </div>
                    )}
                    {!ownRequest && approval.canApprove === false && (
                      <div className="text-xs text-amber-700 mt-0.5">
                        This request needs a superadmin approver.
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={!canDecide}
                      className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-green-700 text-white text-sm disabled:opacity-50"
                      onClick={() => { setActionError(''); setAction({ kind: 'approval', decision: 'approve', request: approval }); }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(ownRequest)}
                      className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-red-600 text-white text-sm disabled:opacity-50"
                      onClick={() => { setActionError(''); setAction({ kind: 'approval', decision: 'reject', request: approval }); }}
                    >
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <PaginationControls
          page={approvalsPage}
          lastPage={Math.max(1, Math.ceil(approvalsTotal / perPage))}
          perPage={perPage}
          total={approvalsTotal}
          onPageChange={setApprovalsPage}
          label="Destructive-action approvals pagination"
        />
      </div>

      <div className="bg-white shadow rounded-lg p-4">
        <h3 className="text-sm font-semibold text-gray-900">
          Admin role requests (second-admin approval)
        </h3>
        {roleRequests.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500">No pending role requests.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100">
            {roleRequests.map((req) => {
              const ownRequest = currentUserId && req.requesterId === currentUserId;
              return (
                <li key={req.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                    <span className="font-medium text-gray-900">{personLabel(req.targetUser)}</span>
                    {req.targetUser?.email && <span className="text-gray-500"> ({req.targetUser.email})</span>}
                    <span className="text-gray-600"> → {req.role?.name ?? 'admin'} role</span>
                    <div className="text-xs text-gray-500 mt-0.5">
                      Requested by {personLabel(req.requester)}
                      {req.createdAt ? ` on ${new Date(req.createdAt).toLocaleString()}` : ''}
                      {req.reason ? ` · “${req.reason}”` : ''}
                    </div>
                    {ownRequest && (
                      <div className="text-xs text-amber-700 mt-0.5">
                        You requested this — a second admin must approve it.
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={Boolean(ownRequest)}
                      title={ownRequest ? 'A second admin must approve your request' : ''}
                      className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-green-700 text-white text-sm disabled:opacity-50"
                      onClick={() => { setActionError(''); setAction({ kind: 'role', decision: 'approve', request: req }); }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-red-600 text-white text-sm"
                      onClick={() => { setActionError(''); setAction({ kind: 'role', decision: 'reject', request: req }); }}
                    >
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <PaginationControls
          page={rolePage}
          lastPage={lastPage}
          perPage={perPage}
          total={roleTotal}
          onPageChange={setRolePage}
          label="Role requests pagination"
        />
      </div>

      <div className="bg-white shadow rounded-lg p-4">
        <h3 className="text-sm font-semibold text-gray-900">Permission / access requests</h3>
        {permissionRequests.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500">No pending permission requests.</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100">
            {permissionRequests.map((req) => (
              <li key={req.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                  <span className="font-medium text-gray-900">{personLabel(req.user)}</span>
                  {req.user?.email && <span className="text-gray-500"> ({req.user.email})</span>}
                  <span className="text-gray-600"> → {req.permission?.name ?? 'requested access'}</span>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {req.createdAt ? `Requested ${new Date(req.createdAt).toLocaleString()}` : ''}
                    {req.reason ? ` · “${req.reason}”` : ''}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-green-700 text-white text-sm"
                    onClick={() => { setActionError(''); setAction({ kind: 'permission', decision: 'approve', request: req }); }}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-red-600 text-white text-sm"
                    onClick={() => { setActionError(''); setAction({ kind: 'permission', decision: 'reject', request: req }); }}
                  >
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(action)}
        title={action?.decision === 'approve' ? 'Approve this request?' : 'Reject this request?'}
        description={describe()}
        confirmLabel={action?.decision === 'approve' ? 'Approve' : 'Reject'}
        destructive={action?.decision === 'reject'}
        requireReason={action?.decision === 'reject'}
        reasonPlaceholder={action?.decision === 'reject' ? 'Why is this being rejected?' : 'Optional note for the audit log'}
        busy={busy}
        error={actionError}
        onConfirm={confirm}
        onCancel={() => setAction(null)}
      />
    </section>
  );
};

export default ApprovalsInbox;
