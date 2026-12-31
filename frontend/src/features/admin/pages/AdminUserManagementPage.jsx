import React from 'react';
import { useUserManagement } from '../hooks/useUserManagement';
import { UserTable, UserDetailsPanel, BulkActionBar, UserFilters } from '../components/users';
import { api, showToast } from '../../../lib/api';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
import { adminApi } from '../services/apiClient';
import { exportAdminList } from '../utils/exportList';
import { datedFilename, maskEmail } from '../utils/csv';
import '../../../styles/shared-pages.css';
import { adminErrorMessage, reportAdminError } from '../utils/adminErrors';
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';
import { AdminPageHeader } from '../components/common/AdminPageHeader';

const AdminUserManagementPage = () => {
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    search: '',
    role: '',
    status: '',
  });
  const {
    loading,
    isRefetching,
    error,
    errorStatus,
    users,
    selectedUser,
    total,
    pagination,
    setSelectedUser,
    auditLogs,
    suspendUser,
    unsuspendUser,
    actionError,
    refetch,
  } = useUserManagement(filters);
  const [exporting, setExporting] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState(() => new Set());
  const [bulkReason, setBulkReason] = React.useState('');
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [bulkResult, setBulkResult] = React.useState('');

  const toggleSelect = (user, checked) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (checked) next.add(user.id); else next.delete(user.id);
    return next;
  });

  // PRD 211: bulk endpoint runs the single-user path per id and
  // reports per-item results; failures stay visible, not hidden.
  const runBulk = async (action) => {
    if (!selectedIds.size || bulkBusy) return;
    if (!window.confirm(`${action === 'suspend' ? 'Suspend' : 'Unsuspend'} ${selectedIds.size} user(s)?`)) return;
    setBulkBusy(true);
    setBulkResult('');
    try {
      const result = await adminApi.bulkUsers({
        action, ids: [...selectedIds], reason: bulkReason.trim() || undefined,
      });
      const failures = result.results.filter((r) => !r.ok);
      setBulkResult(`Bulk ${action}: ${result.succeeded} succeeded, ${result.failed} failed`
        + (failures.length ? ` — ${failures.map((f) => `${String(f.id).slice(0, 8)}: ${f.message ?? 'failed'}`).join('; ')}` : '.'));
      setSelectedIds(new Set(failures.map((f) => f.id)));
      refetch();
    } catch (e) {
      setBulkResult(adminErrorMessage(e, `Bulk ${action} failed.`));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleFiltersChange = (next) => {
    const { page: _page, perPage: _perPage, ...rest } = next;
    setValues(rest, { replace: rest.search !== filters.search });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const result = await exportAdminList({
        resource: 'users',
        filters,
        listFn: (f) => adminApi.listUsers(f),
        filename: datedFilename('admin-users'),
        columns: [
          { key: 'id', label: 'id' },
          { key: 'name', label: 'name' },
          { key: 'email', label: 'email (masked)', value: (u) => maskEmail(u.email) },
          { key: 'role', label: 'role' },
          { key: 'status', label: 'status' },
          { key: 'registeredAt', label: 'registeredAt' },
          { key: 'lastLoginAt', label: 'lastLoginAt' },
          { key: 'emailVerified', label: 'emailVerified' },
        ],
      });
      showToast(
        'Export downloaded',
        result.truncated
          ? `CSV downloaded but truncated at ${result.rows} rows — narrow the filters for a complete export.`
          : 'Users CSV downloaded.',
        result.truncated ? 'warning' : 'success',
      );
    } catch (e) {
      reportAdminError(e, 'users-export'); showToast('Export failed', adminErrorMessage(e, 'Could not export users.'), 'error');
    } finally {
      setExporting(false);
    }
  };
  const [adminForm, setAdminForm] = React.useState({
    name: '',
    email: '',
    password: '',
    passwordConfirmation: '',
  });
  const [adminFormLoading, setAdminFormLoading] = React.useState(false);
  const adminFormValid = adminForm.name.trim().length >= 2
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminForm.email.trim())
    && adminForm.password.length >= 8
    && adminForm.password === adminForm.passwordConfirmation;
  const [adminFormError, setAdminFormError] = React.useState('');
  const [adminFormSuccess, setAdminFormSuccess] = React.useState('');

  const handleAdminAccountSubmit = async (event) => {
    event.preventDefault();
    setAdminFormError('');
    setAdminFormSuccess('');

    if (adminForm.password !== adminForm.passwordConfirmation) {
      setAdminFormError('Passwords do not match.');
      return;
    }

    setAdminFormLoading(true);
    try {
      const response = await api.post('/admin/users/admin-accounts', {
        name: adminForm.name,
        email: adminForm.email,
        password: adminForm.password,
        password_confirmation: adminForm.passwordConfirmation,
      });
      if (response.data?.requires_second_approval || response.status === 202) {
        setAdminFormSuccess(
          'Administrator account creation requires second admin approval. A second admin can approve it in Pending Approvals; the account is not created yet.',
        );
      } else {
        setAdminFormSuccess(`Administrator account created for ${response.data.user.email}.`);
      }
      setAdminForm({ name: '', email: '', password: '', passwordConfirmation: '' });
    } catch (error) {
      setAdminFormError(adminErrorMessage(error, 'Could not create the administrator account. Please try again.'));
    } finally {
      setAdminFormLoading(false);
    }
  };

  if (errorStatus === 403) return <AdminAccessDenied pageName="user management" />;
  return (
    <div className="spa-page">
      <div className="spa-container">
        <AdminPageHeader icon="👥" title="User Management" subtitle="Platform accounts, roles and access." />

        <section className="spa-card spa-card--padded" aria-labelledby="create-admin-heading" style={{ marginBottom: '24px' }}>
          <h2 id="create-admin-heading" className="mb-2 text-lg font-bold text-slate-900">
            Create an administrator account
          </h2>
          <p className="spa-page__subtitle" style={{ marginBottom: '20px' }}>
            Add another platform administrator. Share the initial password with them through a secure channel.
          </p>
          <form onSubmit={handleAdminAccountSubmit} aria-busy={adminFormLoading}>
            <div className="spa-grid spa-grid--2">
              <div className="spa-field">
                <label htmlFor="new-admin-name">Full name</label>
                <input
                  id="new-admin-name"
                  className="spa-input"
                  autoComplete="name"
                  required
                  minLength={2}
                  maxLength={255}
                  disabled={adminFormLoading}
                  value={adminForm.name}
                  onChange={(event) => setAdminForm({ ...adminForm, name: event.target.value })}
                />
              </div>
              <div className="spa-field">
                <label htmlFor="new-admin-email">Email address</label>
                <input
                  id="new-admin-email"
                  className="spa-input"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={255}
                  disabled={adminFormLoading}
                  value={adminForm.email}
                  onChange={(event) => setAdminForm({ ...adminForm, email: event.target.value })}
                />
              </div>
              <div className="spa-field">
                <label htmlFor="new-admin-password">Initial password</label>
                <input
                  id="new-admin-password"
                  className="spa-input"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  disabled={adminFormLoading}
                  value={adminForm.password}
                  onChange={(event) => setAdminForm({ ...adminForm, password: event.target.value })}
                />
              </div>
              <div className="spa-field">
                <label htmlFor="new-admin-password-confirmation">Confirm initial password</label>
                <input
                  id="new-admin-password-confirmation"
                  className="spa-input"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  disabled={adminFormLoading}
                  value={adminForm.passwordConfirmation}
                  onChange={(event) => setAdminForm({ ...adminForm, passwordConfirmation: event.target.value })}
                />
              </div>
            </div>
            {adminFormError && <p className="spa-alert spa-alert--error" role="alert">{adminFormError}</p>}
            {adminFormSuccess && <p className="spa-alert spa-alert--success" role="status">{adminFormSuccess}</p>}
            <button type="submit" className="spa-btn spa-btn--primary" disabled={adminFormLoading || !adminFormValid}>
              {adminFormLoading ? 'Creating account…' : 'Create administrator'}
            </button>
          </form>
        </section>

        <UserFilters filters={filters} onFiltersChange={handleFiltersChange} />

        {error && (
          <div className="spa-alert spa-alert--error" role="alert">{error} <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button></div>
        )}

        <div className="spa-card">
          <div style={{ padding: '16px', borderBottom: '1px solid #E3E4E6' }}>
            <BulkActionBar loading={loading || isRefetching} total={total} onRefresh={refetch}
              selectedCount={selectedIds.size} reason={bulkReason} onReasonChange={setBulkReason}
              onBulkSuspend={() => runBulk('suspend')} onBulkUnsuspend={() => runBulk('unsuspend')}
              onClearSelection={() => setSelectedIds(new Set())}
              bulkBusy={bulkBusy} bulkResult={bulkResult} />
            <button type="button" className="spa-btn" onClick={handleExport} disabled={exporting} style={{ marginLeft: '8px' }}>
              {exporting ? 'Exporting…' : 'Export CSV'}
            </button>
          </div>

          <div className="spa-grid spa-grid--3" style={{ padding: '16px' }}>
            <div className="min-w-0 md:col-span-2">
              <UserTable
                loading={loading}
                users={users}
                onRowClick={(u) => setSelectedUser(u)}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
              />
            </div>
            <div className="min-w-0">
              <UserDetailsPanel
                user={selectedUser}
                auditLogs={auditLogs}
                loading={loading}
                actionError={actionError}
                onSuspend={suspendUser}
                onUnsuspend={unsuspendUser}
              />
            </div>
          </div>
          <div style={{ padding: '0 16px' }}>
            <PaginationControls
              page={pagination.currentPage}
              lastPage={pagination.lastPage}
              perPage={pagination.perPage}
              total={pagination.total}
              disabled={isRefetching}
              onPageChange={setPage}
              onPerPageChange={setPerPage}
              label="Users pagination"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminUserManagementPage;
