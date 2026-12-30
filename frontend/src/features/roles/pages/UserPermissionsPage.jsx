import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api, showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { getUserRoles, isAdminUser } from '../../../lib/authRoles';
import { useUserPermissionsStore } from '../store/rolesStores';

const ACCESS_OPTIONS = [
  { value: 'admin-access', label: 'Admin access' },
  { value: 'organizer-access', label: 'Organizer access' },
];

const UserPermissionsPage = () => {
  const location = useLocation();
  const { user } = useAuthContext();
  const [showDeniedBanner, setShowDeniedBanner] = useState(
    Boolean(location.state?.deniedByRole)
  );

  // Access request form state. No default selection: defaulting to
  // 'admin-access' meant the most privileged request was one careless
  // submit away; the user must choose explicitly.
  const [requestedPermission, setRequestedPermission] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [requestStatus, setRequestStatus] = useState(null); // 'submitted' | 'pending' | null
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    if (location.state?.message) {
      showToast('Notice', location.state.message, location.state.messageType || 'warning');
    }
  }, [location.state?.message, location.state?.messageType]);

  const userRoles = getUserRoles(user);
  const isAdmin = isAdminUser(user); // includes superadmin/super_admin

  // PRD 219: permissions/requests/collapsed groups live in the
  // user-permissions Zustand store (survives navigation, reset on logout).
  const myPerms = useUserPermissionsStore((s) => s.myPerms);
  const myRequests = useUserPermissionsStore((s) => s.myRequests);
  const permsError = useUserPermissionsStore((s) => s.permsError);
  const requestsError = useUserPermissionsStore((s) => s.requestsError);
  const collapsedGroups = useUserPermissionsStore((s) => s.collapsedGroups);
  const toggleGroup = useUserPermissionsStore((s) => s.toggleGroup);
  const loadMine = useCallback(
    () => useUserPermissionsStore.getState().loadMine(
      (e) => friendlyErrorMessage(e, 'Could not load your permissions. Please try again.'),
    ),
    [],
  );
  useEffect(() => { void loadMine(); }, [loadMine, requestStatus]);

  // PRD 298: role changed while viewing (e.g. an admin just granted or
  // revoked a role) — notify and reload permissions in place.
  const prevRolesRef = useRef(null);
  const rolesKey = userRoles.join(',');
  useEffect(() => {
    if (prevRolesRef.current && prevRolesRef.current !== rolesKey) {
      showToast('Your permissions have changed', 'Reloading your permissions…', 'info');
      void loadMine();
    }
    if (rolesKey) prevRolesRef.current = rolesKey;
  }, [rolesKey, loadMine]);

  // Step 191: group the full catalog (granted + ungranted) by category
  // for collapsible cards; fall back to granted-only for older payloads.
  const catalog = myPerms?.availablePermissions?.length
    ? myPerms.availablePermissions
    : (myPerms?.permissions ?? []).map((perm) => ({ ...perm, granted: true }));
  const permGroups = {};
  catalog.forEach((perm) => {
    const group = perm.group || 'general';
    permGroups[group] = [...(permGroups[group] ?? []), perm];
  });

  const handleAccessRequest = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setStatusMessage('');

    try {
      await api.post('/permissions/request', {
        requestedPermission,
        reason: reason.trim(),
      });
      useUserPermissionsStore.getState().addPendingRequest({
        id: `pending-${requestedPermission}`,
        status: 'pending',
        permission: { name: requestedPermission },
        createdAt: new Date().toISOString(),
      });
      setRequestStatus('submitted');
      setReason('');
      showToast('Request Sent', 'Your access request has been submitted for review.', 'success');
    } catch (err) {
      if (err?.response?.status === 409) {
        setRequestStatus('pending');
        showToast('Already Pending', err?.response?.data?.message || 'A request is already under review.', 'info');
      } else {
        // 400/422: specific validation message; 429: rate-limit wording;
        // network/5xx: friendly fallback (never raw axios text).
        const msg = friendlyErrorMessage(err, 'Could not submit your request. Please try again.');
        setStatusMessage(msg);
        showToast('Request Failed', msg, 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  // PRD 298: nothing loaded at all (e.g. no connection on first load)
  // is a full-screen error with Retry, not a half-empty page.
  if (myPerms === null && myRequests === null && permsError && requestsError) {
    return (
      <div className="mx-auto max-w-3xl">
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center">
          <h1 className="text-xl font-bold text-red-800 mb-2">Something went wrong</h1>
          <p className="text-sm text-red-700 mb-4">{permsError}</p>
          <button type="button" onClick={() => void loadMine()}
            className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700">
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mx-auto max-w-3xl">
        {showDeniedBanner && (
          <div
            role="alert"
            className="mb-6 flex items-start justify-between gap-4 bg-amber-50 border border-amber-200 rounded-xl p-4"
          >
            <div>
              <h2 className="text-sm font-bold text-amber-800 mb-1">
                Admin access required
              </h2>
              <p className="text-sm text-amber-700">
                {location.state?.attemptedPath
                  ? `The page ${location.state.attemptedPath} is only available to administrators.`
                  : 'That page is only available to administrators.'}{' '}
                You have been taken to your permissions instead.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDeniedBanner(false)}
              aria-label="Dismiss message"
              className="text-amber-500 hover:text-amber-700 font-bold text-lg leading-none"
            >
              ×
            </button>
          </div>
        )}

        <div className="mb-8">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">Your Permissions</h1>
          <p className="mt-2 text-sm text-slate-500">
            View your current role assignments and permission levels.
          </p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm mb-6">
          <h2 className="text-lg font-bold text-slate-800 mb-4">Current Role</h2>
          <div className="flex items-center gap-4">
            <span className="px-4 py-2 bg-slate-100 text-slate-700 font-semibold rounded-lg">
              {userRoles.length > 0 ? userRoles.join(', ') : 'No roles assigned'}
            </span>
            {isAdmin && (
              <span className="px-3 py-1 bg-indigo-100 text-indigo-700 text-xs font-semibold rounded-full">
                Administrator
              </span>
            )}
          </div>
          <p className="mt-3 text-sm text-slate-500">
            {isAdmin
              ? 'You have full administrative access to the platform.'
              : userRoles.length === 0
                ? 'You have no roles assigned. Contact an administrator to request access.'
                : `You have the ${userRoles[0]} role. Contact an administrator to request elevated permissions if needed.`}
          </p>
        </div>

        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm mb-6">
          <h2 className="text-lg font-bold text-slate-800 mb-1">Granted permissions</h2>
          {permsError ? (
            <p role="alert" className="text-sm text-red-600">
              {permsError}{' '}
              <button type="button" className="font-semibold underline" onClick={() => void loadMine()}>
                Retry
              </button>
            </p>
          ) : myPerms === null ? (
            <p className="text-sm text-slate-500" role="status">Loading your permissions…</p>
          ) : catalog.length === 0 ? (
            <p className="text-sm text-slate-500">
              You have no permissions yet. Your role may still let you use the platform;
              request elevated access below if you need more.
            </p>
          ) : (
            <>
              <p className="text-sm text-slate-500 mb-4">
                {myPerms.permissionCount} granted permission{myPerms.permissionCount === 1 ? '' : 's'}
                {' '}(direct grants and via your role). Permissions you do not hold are grayed out.
              </p>
              {Object.entries(permGroups).map(([group, perms]) => {
                const grantedInGroup = perms.filter((perm) => perm.granted).length;
                const collapsed = Boolean(collapsedGroups[group]);
                return (
                  <div key={group} className="mb-3 rounded-lg border border-slate-200">
                    <button
                      type="button"
                      aria-expanded={!collapsed}
                      onClick={() => toggleGroup(group)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left"
                    >
                      <span className="text-sm font-semibold uppercase tracking-wide text-slate-600">
                        {group}
                      </span>
                      <span className="text-xs text-slate-400">
                        {grantedInGroup}/{perms.length} granted {collapsed ? '▸' : '▾'}
                      </span>
                    </button>
                    {!collapsed && (
                      <ul className="space-y-1 px-4 pb-3">
                        {perms.map((perm) => (
                          <li
                            key={perm.id}
                            className={`flex items-center gap-2 text-sm ${perm.granted ? 'text-slate-700' : 'text-slate-400'}`}
                          >
                            <span aria-hidden="true" className={perm.granted ? 'text-emerald-600 font-bold' : 'font-bold'}>
                              {perm.granted ? '✓' : '—'}
                            </span>
                            <span className="font-medium">{perm.name}</span>
                            {perm.description && <span className="text-slate-400">— {perm.description}</span>}
                            {perm.granted
                              ? <span className="text-xs text-slate-400">({perm.source})</span>
                              : <span className="text-xs text-slate-400">(not granted)</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </>
          )}
          {isAdmin && (
            <Link to="/admin/roles" className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">
              Manage other users' permissions →
            </Link>
          )}
        </div>

        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm mb-6">
          <h2 className="text-lg font-bold text-slate-800 mb-3">Your access requests</h2>
          {requestsError && myRequests === null ? (
            <p role="alert" className="text-sm text-red-600">
              {requestsError}{' '}
              <button type="button" className="font-semibold underline" onClick={() => void loadMine()}>
                Retry
              </button>
            </p>
          ) : myRequests === null ? (
            <p className="text-sm text-slate-500" role="status">Loading your requests…</p>
          ) : (myRequests ?? []).length === 0 ? (
            <p className="text-sm text-slate-500">You have not requested elevated access.</p>
          ) : (
            <ul className="space-y-2">
              {myRequests.map((req) => (
                <li key={req.id} className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                  <span className="font-medium">{req.permission?.name ?? 'access'}</span>
                  <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
                    req.status === 'approved' ? 'bg-emerald-100 text-emerald-800'
                      : req.status === 'denied' ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-800'}`}>
                    {req.status}
                  </span>
                  {req.createdAt && (
                    <span className="text-slate-400">
                      {new Date(req.createdAt).toLocaleDateString()}
                    </span>
                  )}
                  {req.approvalReason && <span className="text-slate-500">— {req.approvalReason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>

        {!isAdmin && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-6">
            <h3 className="text-lg font-semibold text-amber-800 mb-2">Need different access?</h3>

            {requestStatus === 'submitted' ? (
              <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-4">
                Your request has been submitted. An administrator will review it
                soon — your roles will update here automatically once approved.
              </div>
            ) : requestStatus === 'pending' ? (
              <div className="text-sm text-sky-700 bg-sky-50 border border-sky-200 rounded-lg p-4">
                You already have a request under review. Administrators have been
                notified — no need to submit again.
              </div>
            ) : (
              <>
                <p className="text-sm text-amber-700 mb-4">
                  Submit a request and your platform administrator will review
                  it. Once they approve, your access updates here automatically.
                </p>
                <form onSubmit={handleAccessRequest} className="space-y-4">
                  <div>
                    <label htmlFor="access-level" className="block text-sm font-medium text-slate-900 mb-1">
                      Access Level
                    </label>
                    <select
                      id="access-level"
                      required
                      value={requestedPermission}
                      onChange={(e) => setRequestedPermission(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    >
                      <option value="" disabled>Select the access you need…</option>
                      {ACCESS_OPTIONS.filter(
                        (opt) => !(opt.value === 'organizer-access' && userRoles.includes('organizer')),
                      ).map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="access-reason" className="block text-sm font-medium text-slate-900 mb-1">
                      Why do you need this? <span className="text-slate-400 font-normal">(min. 10 characters)</span>
                    </label>
                    <textarea
                      id="access-reason"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      required
                      minLength={10}
                      maxLength={1000}
                      rows={3}
                      placeholder="e.g., I organise community events and need to create listings and sell tickets."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>
                  {statusMessage && (
                    <div role="alertdialog" aria-label="Request failed"
                      className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                      <p>{statusMessage}</p>
                      <button type="submit" disabled={submitting}
                        className="mt-2 font-semibold underline disabled:opacity-50">
                        Retry
                      </button>
                    </div>
                  )}
                  <div className="flex items-center gap-3">
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                    >
                      {submitting ? 'Submitting…' : 'Submit Request'}
                    </button>
                    <Link
                      to="/settings/account"
                      className="text-sm font-semibold text-slate-500 hover:text-slate-700 transition-colors"
                    >
                      ← Back to Account
                    </Link>
                    <Link
                      to="/dashboard"
                      className="text-sm font-semibold text-slate-500 hover:text-slate-700 transition-colors"
                    >
                      Dashboard
                    </Link>
                  </div>
                </form>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default UserPermissionsPage;
