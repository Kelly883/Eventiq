import React from 'react';

export const UserDetailsPanel = ({ user, auditLogs, loading, onSuspend, onUnsuspend, actionError }) => {
  const [reason, setReason] = React.useState('');
  if (loading) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  if (!user) return <div className="text-sm text-gray-500">Select a user</div>;

  const suspended = user.status === 'suspended';
  return (
    <div className="p-4 border rounded">
      <div className="font-semibold text-gray-900">{user.name ?? 'User'}</div>
      <div className="text-sm text-gray-600 mt-1">{user.email}</div>
      <div className="text-sm text-gray-600 mt-1">Role: {user.role ?? '—'} · Status: {user.status ?? '—'}</div>
      <div className="text-sm text-gray-600 mt-1">
        Email verified: {user.emailVerified ? 'yes' : 'no'} · 2FA: {user.twoFactorEnabled ? 'enabled' : 'off'}
      </div>
      {suspended && (
        <div className="text-sm text-red-700 mt-1">
          Suspended{user.suspensionDate ? ` on ${new Date(user.suspensionDate).toLocaleString()}` : ''}
          {user.suspensionReason ? `: ${user.suspensionReason}` : ''}
          {user.suspendedUntil ? ` (until ${new Date(user.suspendedUntil).toLocaleString()})` : ''}
        </div>
      )}
      {actionError && <div className="text-sm text-red-700 mt-2" role="alert">{actionError}</div>}
      <div className="mt-3 space-y-2">
        {!suspended && (
          <>
            <input
              className="w-full border rounded px-3 py-2 text-sm"
              placeholder="Suspension reason (required)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button
              type="button"
              disabled={!reason.trim()}
              className="px-3 py-1.5 rounded bg-red-600 text-white text-sm disabled:opacity-50"
              onClick={() => {
                if (window.confirm(`Suspend ${user.email}?`)) onSuspend?.(user.id, reason.trim());
              }}
            >
              Suspend user
            </button>
          </>
        )}
        {suspended && (
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-gray-900 text-white text-sm"
            onClick={() => {
              if (window.confirm(`Unsuspend ${user.email}?`)) onUnsuspend?.(user.id);
            }}
          >
            Unsuspend user
          </button>
        )}
      </div>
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
