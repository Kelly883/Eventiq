import React from 'react';
import { ConfirmDialog } from '../common/ConfirmDialog';

export const UserDetailsPanel = ({ user, auditLogs, loading, onSuspend, onUnsuspend, actionError }) => {
  const [dialog, setDialog] = React.useState(null); // 'suspend' | 'unsuspend'
  const [busy, setBusy] = React.useState(false);
  if (loading && !user) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  if (!user) return <div className="text-sm text-gray-500">Select a user</div>;

  const suspended = user.status === 'suspended';

  const confirm = async (reason) => {
    setBusy(true);
    try {
      if (dialog === 'suspend') await onSuspend?.(user.id, reason);
      else await onUnsuspend?.(user.id);
      setDialog(null);
    } catch {
      // actionError is surfaced by the hook; keep dialog open to retry.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 break-words p-4 border rounded">
      <div className="font-semibold text-gray-900">{user.name ?? 'User'}</div>
      <div className="text-sm text-gray-600 mt-1 [overflow-wrap:anywhere]">{user.email}</div>
      <div className="text-sm text-gray-600 mt-1">Role: {user.role ?? '—'} · Status: {user.status ?? '—'}</div>
      <div className="text-sm text-gray-600 mt-1">
        Email verified: {(user.emailVerified || user.emailVerifiedAt) ? `yes${user.emailVerifiedAt ? ` (${new Date(user.emailVerifiedAt).toLocaleDateString()})` : ''}` : 'no'} · 2FA: {user.twoFactorEnabled ? 'enabled' : 'off'}
      </div>
      {suspended && (
        <div className="text-sm text-red-700 mt-1">
          Suspended{user.suspensionDate ? ` on ${new Date(user.suspensionDate).toLocaleString()}` : ''}
          {user.suspensionReason ? `: ${user.suspensionReason}` : ''}
          {user.suspendedUntil ? ` (until ${new Date(user.suspendedUntil).toLocaleString()})` : ''}
        </div>
      )}
      {actionError && <div className="text-sm text-red-700 mt-2" role="alert">{actionError}</div>}
      <div className="mt-3">
        {!suspended ? (
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-red-600 text-white text-sm"
            onClick={() => setDialog('suspend')}
          >
            Suspend user
          </button>
        ) : (
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-gray-900 text-white text-sm"
            onClick={() => setDialog('unsuspend')}
          >
            Unsuspend user
          </button>
        )}
      </div>
      <ConfirmDialog
        open={dialog === 'suspend'}
        title={`Suspend ${user.email}?`}
        description="The user will be unable to sign in or use the platform until an admin unsuspends them. The reason is recorded in the audit log."
        confirmLabel="Suspend user"
        destructive
        requireReason
        reasonPlaceholder="Why is this account being suspended?"
        busy={busy}
        error={actionError ?? ''}
        onConfirm={confirm}
        onCancel={() => setDialog(null)}
      />
      <ConfirmDialog
        open={dialog === 'unsuspend'}
        title={`Unsuspend ${user.email}?`}
        description="The user will be able to sign in again immediately."
        confirmLabel="Unsuspend user"
        reasonLabel={null}
        busy={busy}
        error={actionError ?? ''}
        onConfirm={confirm}
        onCancel={() => setDialog(null)}
      />
      <div className="mt-4">
        <div className="text-sm font-semibold text-gray-900">Audit Logs</div>
        {(auditLogs || []).length === 0 ? (
          <div className="text-sm text-gray-500 mt-1">No audit entries for this user</div>
        ) : (
          <ul className="mt-1 space-y-1 text-sm text-gray-600">
            {auditLogs.map((log) => (
              <li key={log.id}>
                {log.action} — {log.createdAt ? new Date(log.createdAt).toLocaleString() : ''}
                {log.performedByName ? ` by ${log.performedByName}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
