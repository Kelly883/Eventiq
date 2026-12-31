import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import Skeleton from '../../../components/Skeleton';
import { useAuthContext } from '../../auth/context/AuthContext';
import TemplateEditor from './TemplateEditor';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';

// Backend contract (routes/api.php, PushTemplateManagementController):
//   GET    /admin/push-templates?page&search -> resource collection + meta
//   POST   /admin/push-templates             {name,type,title,body,variables?,is_active?}
//   PATCH  /admin/push-templates/{id}        (no PUT route)
//   DELETE /admin/push-templates/{id}
//   POST   /admin/push-templates/send-test   {user_id, title?, body?}
// Resource exposes isActive; writes accept is_active (isActive sent too,
// defensively, for a parallel backend that may accept the camelCase name).
const normalizeTemplate = (t) => (t ? { ...t, isActive: t.isActive ?? t.is_active ?? false } : t);

/**
 * PRD 317: plain-language push-template errors. Validation (400/422)
 * field text is shown; 5xx bodies and raw network errors never reach
 * the UI. Callers pass a specific 404 message where the missing thing
 * is known (e.g. the test-send user).
 */
export function pushErrorMessage(err, fallback = 'Something went wrong. Please try again.', { notFound } = {}) {
  if (!err?.response) {
    if (err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message ?? '')) {
      return 'Connection timeout. Check your internet connection and try again.';
    }
    return 'Check your internet connection and try again.';
  }
  return friendlyErrorMessage(err, fallback, {
    403: "You don't have permission to manage push notification templates.",
    404: notFound || 'That push template could not be found.',
    429: 'Too many requests. Please wait a moment and try again.',
  });
}

const fetchTemplates = async ({ page = 1, search = '' } = {}) => {
  const params = { page };
  if (search.trim()) params.search = search.trim();
  const response = await api.get('/admin/push-templates', { params });
  const body = response.data ?? {};
  const rows = Array.isArray(body) ? body : body.data ?? [];
  return {
    templates: (Array.isArray(rows) ? rows : []).map(normalizeTemplate),
    meta: body.meta ?? { total: rows.length, current_page: page, last_page: 1 },
  };
};

const createTemplate = async (payload) => {
  const response = await api.post('/admin/push-templates', payload);
  return normalizeTemplate(response.data?.data || response.data);
};

const updateTemplate = async ({ id, ...payload }) => {
  const response = await api.patch(`/admin/push-templates/${encodeURIComponent(id)}`, payload);
  return normalizeTemplate(response.data?.data || response.data);
};

const deleteTemplate = async (id) => {
  await api.delete(`/admin/push-templates/${encodeURIComponent(id)}`);
};

const sendTestPush = async ({ userId, title, body }) => {
  const response = await api.post('/admin/push-templates/send-test', {
    user_id: userId, title, body,
  });
  return response.data;
};

const DEFAULT_PUSH_TEMPLATES = [
  {
    name: 'Order Confirmation',
    type: 'order_confirmation',
    title: 'Order Confirmed',
    body: 'Your order #{{order.id}} is confirmed! View your tickets.',
    is_active: true,
  },
  {
    name: 'Event Reminder',
    type: 'event_reminder',
    title: 'Event Tomorrow',
    body: '{{event.title}} is tomorrow at {{event.date}}. See you there!',
    is_active: true,
  },
  {
    name: 'Check-in Alert',
    type: 'checkin_alert',
    title: 'Ticket Scanned',
    body: 'Your ticket {{ticket.code}} was just scanned at {{event.venue}}.',
    is_active: true,
  },
];

const seedDefaultPushTemplates = async () => {
  const results = [];
  for (const t of DEFAULT_PUSH_TEMPLATES) {
    const response = await api.post('/admin/push-templates', t);
    results.push(response.data?.data || response.data);
  }
  return results;
};


const typeLabels = {
  order_confirmation: 'Order Confirmation',
  event_reminder: 'Event Reminder',
  checkin_alert: 'Check-in Alert',
  promotional: 'Promotional',
  custom: 'Custom',
};

const TemplateModal = ({ isOpen, onClose, onSubmit, isLoading, initial, error = null, deleted = false, onDeletedClose = null }) => {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
      <div role="dialog" aria-modal="true" aria-label={initial ? 'Edit Push Template' : 'Create Push Template'} className="bg-white rounded-2xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-slate-900">{initial ? 'Edit Push Template' : 'Create Push Template'}</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="min-h-[44px] min-w-[44px] text-slate-400 hover:text-slate-600 text-xl">×</button>
          </div>
          {deleted ? (
            <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="text-base font-semibold text-amber-900">This template was deleted</h3>
              <p className="mt-1 text-sm text-amber-800">
                Another admin deleted “{initial?.name ?? 'this template'}” while you were
                editing it, so your changes could not be saved. The template list has
                been refreshed. Copy anything you still need from your draft before
                closing, then create a new template if it is still wanted.
              </p>
              <button type="button" onClick={onDeletedClose ?? onClose}
                className="mt-4 min-h-[44px] rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700">
                Back to templates
              </button>
            </div>
          ) : (
            <TemplateEditor key={initial?.id ?? 'new'} template={initial ?? null} onSave={onSubmit} onCancel={onClose} loading={isLoading} error={error} />
          )}
        </div>
      </div>
    </div>
  );
};

const DeleteConfirmModal = ({ isOpen, onClose, onConfirm, templateName, isLoading }) => {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
      <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
        <h2 className="text-lg font-bold text-slate-900">Delete Push Template</h2>
        <p className="mt-2 break-words text-sm text-slate-500">
          Are you sure you want to delete <span className="font-semibold text-slate-700">“{templateName}”</span>?
          This cannot be undone.
        </p>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-600">Cancel</button>
          <button type="button"
            onClick={onConfirm}
            disabled={isLoading}
            className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 disabled:opacity-50"
          >
            {isLoading ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
};

const SendTestModal = ({ template, defaultUserId, isLoading, onClose, onSend, result = null, onDismissResult = null }) => {
  const [userId, setUserId] = React.useState(defaultUserId ?? '');
  React.useEffect(() => { setUserId(defaultUserId ?? ''); }, [defaultUserId, template]);
  if (!template) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
      <form role="dialog" aria-modal="true" aria-label="Send Test Notification"
        className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6"
        onSubmit={(e) => { e.preventDefault(); if (String(userId).trim()) onSend(template, String(userId).trim()); }}>
        <h2 className="text-lg font-bold text-slate-900">Send Test Notification</h2>
        <p className="mt-2 text-sm text-slate-500">
          Send “{template.name}” to a user&apos;s registered devices. Defaults to your own account;
          the server rejects unknown user IDs.
        </p>
        <label htmlFor="push-test-user-id" className="mt-4 block text-sm font-medium text-slate-700">User ID</label>
        <input id="push-test-user-id" value={userId} onChange={(e) => setUserId(e.target.value)}
          required className="min-h-[44px] mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        {result && (
          <p role="alert" className={`mt-4 rounded-lg border p-3 text-sm ${result.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'}`}>
            {result.message}{' '}
            {!result.ok && (
              <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline"
                onClick={() => { if (String(userId).trim()) onSend(template, String(userId).trim()); }}>
                Retry
              </button>
            )}{' '}
            <button type="button" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline" onClick={onDismissResult}>Dismiss</button>
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-600">Cancel</button>
          <button type="submit" disabled={isLoading || !String(userId).trim()}
            className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
            {isLoading ? 'Sending…' : 'Send Test Notification'}
          </button>
        </div>
      </form>
    </div>
  );
};

const AdminPushTemplateManagementPage = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // PRD 263 deep link: /admin/settings/push-templates/:templateId
  // (the splat of the push-templates/* route) opens that template.
  const splat = useParams()['*'] ?? '';
  const splatHead = splat.split('/').filter(Boolean)[0] ?? null;
  const deepLinkId = splatHead && /^\d+$/.test(splatHead) ? splatHead : null;
  const { user } = useAuthContext() ?? {};
  const [page, setPage] = React.useState(1);
  const [searchQuery, setSearchQuery] = React.useState('');
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['push-templates', { page, search: searchQuery }],
    queryFn: () => fetchTemplates({ page, search: searchQuery }),
    placeholderData: (previous) => previous,
  });
  const templates = React.useMemo(() => data?.templates ?? [], [data]);
  const meta = data?.meta ?? {};
  const lastPage = meta.last_page ?? 1;
  const [showCreate, setShowCreate] = React.useState(false);
  const [editing, setEditing] = React.useState(null);
  const [deleting, setDeleting] = React.useState(null);
  const [testTemplate, setTestTemplate] = React.useState(null);
  // PRD 317: template deleted by another admin while editing.
  const [deletedTemplateId, setDeletedTemplateId] = React.useState(null);
  const [deletedNotice, setDeletedNotice] = React.useState('');
  const [testResult, setTestResult] = React.useState(null);

  const invalidate = React.useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['push-templates'] }),
    [queryClient],
  );

  const closeEditor = React.useCallback(() => {
    setEditing(null);
    setDeletedTemplateId(null);
    if (deepLinkId) navigate('/admin/settings/push-templates', { replace: true });
  }, [deepLinkId, navigate]);

  // Open the deep-linked template once: from the loaded page when
  // present, otherwise fetch it directly (it may be on another page).
  const deepLinkOpenedRef = React.useRef(null);
  React.useEffect(() => {
    if (!deepLinkId || deepLinkOpenedRef.current === deepLinkId) return;
    const inList = templates.find((t) => String(t.id) === String(deepLinkId));
    if (inList) {
      deepLinkOpenedRef.current = deepLinkId;
      setEditing(inList);
      return;
    }
    if (isLoading) return;
    deepLinkOpenedRef.current = deepLinkId;
    api.get(`/admin/push-templates/${encodeURIComponent(deepLinkId)}`)
      .then((response) => {
        const template = normalizeTemplate(response.data?.data || response.data);
        if (template?.id != null) setEditing(template);
        else showToast('Template not found', 'That push template does not exist.', 'error');
      })
      .catch((err) => {
        if (err?.response?.status === 404) {
          setDeletedNotice('This template was deleted. It no longer exists, so it cannot be edited.');
          invalidate();
        } else {
          showToast('Template not found', 'That push template does not exist or could not be loaded.', 'error');
        }
      });
  }, [deepLinkId, templates, isLoading, invalidate]);

  const createMutation = useMutation({
    mutationFn: createTemplate,
    onSuccess: () => {
      invalidate();
      showToast('Template created', 'Push notification template created.', 'success');
      setShowCreate(false);
    },
    onError: (err) => showToast('Creation failed', pushErrorMessage(err, 'Failed to create template.'), 'error'),
  });

  const updateMutation = useMutation({
    mutationFn: updateTemplate,
    onSuccess: () => {
      invalidate();
      showToast('Template saved', 'Push notification template updated.', 'success');
      closeEditor();
    },
    onError: (err, variables) => {
      if (err?.response?.status === 404) {
        // Deleted by another admin mid-edit: distinct state in the
        // modal (draft stays visible behind it until closed) and the
        // list refreshes so the row disappears.
        setDeletedTemplateId(variables?.id ?? editing?.id ?? null);
        invalidate();
        return;
      }
      showToast('Save failed', pushErrorMessage(err, 'Failed to update template.'), 'error');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteTemplate,
    onSuccess: () => {
      invalidate();
      showToast('Template deleted', 'Push notification template deleted.', 'success');
      setDeleting(null);
      // PRD 235: deleting the last row of a later page must not strand
      // the admin on an empty page.
      if (templates.length <= 1 && page > 1) setPage(page - 1);
    },
    onError: (err) => {
      if (err?.response?.status === 404) {
        setDeleting(null);
        setDeletedNotice('This template was deleted. Another admin already removed it; the list has been refreshed.');
        invalidate();
        return;
      }
      showToast('Deletion failed', pushErrorMessage(err, 'Failed to delete template.'), 'error');
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }) => updateTemplate({ id, is_active: !isActive, isActive: !isActive }),
    onSuccess: () => {
      invalidate();
    },
    onError: (err) => {
      if (err?.response?.status === 404) {
        setDeletedNotice('This template was deleted. Another admin removed it; the list has been refreshed.');
        invalidate();
        return;
      }
      showToast('Update failed', pushErrorMessage(err, 'Failed to toggle template.'), 'error');
    },
  });

  // Single test-send flow (one mutation, guarded against double-submit).
  const sendTestMutation = useMutation({
    mutationFn: sendTestPush,
    onSuccess: (result) => {
      setTestResult({ ok: true, message: result?.message || 'Test notification queued for your devices.' });
      showToast('Test push queued', result?.message || 'Test notification queued for your devices.', 'success');
    },
    onError: (err) => {
      const message = pushErrorMessage(err, 'Failed to send test push.', {
        notFound: 'User not found. Check the User ID and try again.',
      });
      setTestResult({ ok: false, message });
      showToast('Test push failed', message, 'error');
    },
  });
  const sendTestInFlight = React.useRef(false);
  const handleSendTest = (template, userId) => {
    if (sendTestInFlight.current) return;
    if (!userId) {
      showToast('Test push unavailable', 'Enter a user ID to send the test to.', 'error');
      return;
    }
    setTestResult(null);
    sendTestInFlight.current = true;
    sendTestMutation.mutate(
      { userId, title: template.title, body: template.body },
      { onSettled: () => { sendTestInFlight.current = false; } }, // result stays visible until dismissed/closed
    );
  };

  const seedMutation = useMutation({
    mutationFn: seedDefaultPushTemplates,
    onSuccess: () => {
      invalidate();
      showToast('Templates seeded', 'Default push notification templates created.', 'success');
    },
    onError: (err) => {
      // Partial seed: refresh so created templates show and the seed
      // button cannot duplicate them on retry.
      invalidate();
      showToast('Seeding failed', pushErrorMessage(err, 'Failed to seed default templates.'), 'error');
    },
  });

  const filtered = templates; // server-side search + pagination

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton variant="text" className="h-6 w-56" />
        <Skeleton variant="card" className="h-16" />
        <Skeleton variant="card" className="h-16" />
        <Skeleton variant="card" className="h-16" />
      </div>
    );
  }

  if (isError) {
    const accessDenied = error?.response?.status === 403;
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center" role="alert">
        <h1 className="text-lg font-bold text-red-800">
          {accessDenied ? 'Access Denied' : 'Failed to load templates'}
        </h1>
        <p className="mt-1 text-sm text-red-700">
          {pushErrorMessage(error, 'Failed to load templates. Please try again.')}
        </p>
        <button type="button" onClick={() => refetch()}
          className="min-h-[44px] inline-flex items-center justify-center mt-4 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader icon="📱" title="Push Notification Templates" subtitle="Manage templates used for push notifications." actions={(
        <button type="button"
          onClick={() => setShowCreate(true)}
          className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 shrink-0"
        >
          + New Template
        </button>
      )} />

      {deletedNotice && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="min-w-0 text-sm font-medium text-amber-900">{deletedNotice}</p>
          <button type="button" onClick={() => setDeletedNotice('')}
            className="min-h-[44px] shrink-0 rounded-lg border border-amber-300 px-3 text-sm font-semibold text-amber-800 hover:bg-amber-100">
            Dismiss
          </button>
        </div>
      )}

      <div className="relative">
        <input
          aria-label="Search push templates"
          value={searchQuery}
          onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
          placeholder="Search templates…"
          className="min-h-[44px] w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">🔍</span>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center shadow-sm">
          <div className="text-4xl mb-3">📱</div>
          <h3 className="font-bold text-slate-800">No push templates found</h3>
          <p className="text-sm text-slate-500 mt-1">
            {searchQuery.trim()
              ? 'Try a different search.'
              : 'Create your first push notification template to get started.'}
          </p>
          {!searchQuery.trim() && (
            <div className="mt-5 space-y-3">
              <button type="button"
                onClick={() => seedMutation.mutate()}
                disabled={seedMutation.isPending}
                className="min-h-[44px] w-full flex items-center justify-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white rounded-lg text-sm font-semibold transition-colors"
              >
                {seedMutation.isPending ? 'Seeding...' : '✨ Seed Default Templates'}
              </button>
              <p className="text-xs text-slate-500 text-center">
                Instantly create Order Confirmation, Event Reminder, and Check-in Alert templates.
              </p>
              <button type="button"
                onClick={() => setShowCreate(true)}
                className="min-h-[44px] w-full flex items-center justify-center gap-2 px-4 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors"
              >
                Create Custom Template
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm divide-y divide-slate-100 overflow-hidden">
          {filtered.map((template) => (
            <div key={template.id} className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="min-w-0 break-words font-semibold text-slate-800">{template.name}</span>
                  <span className="px-2 py-0.5 bg-slate-100 text-slate-500 text-[10px] font-bold rounded-full uppercase tracking-wide">
                    {typeLabels[template.type] || template.type}
                  </span>
                  <button type="button"
                    disabled={toggleActiveMutation.isPending && toggleActiveMutation.variables?.id === template.id}
                    onClick={() => toggleActiveMutation.mutate({ id: template.id, isActive: template.isActive })}
                    className={`min-h-[44px] inline-flex items-center justify-center px-2 py-0.5 text-[10px] font-bold rounded-full ${
                      template.isActive
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-100 text-slate-400'
                    }`}
                    title="Click to toggle active state"
                    aria-pressed={Boolean(template.isActive)}
                    aria-label={`${template.name} is ${template.isActive ? 'active' : 'inactive'} — toggle active state`}
                  >
                    {template.isActive ? '● Active' : '○ Inactive'}
                  </button>
                </div>
                <p className="text-sm text-slate-600 mt-1 truncate">{template.title}</p>
                <p className="text-xs text-slate-400 mt-0.5 truncate">{template.body}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button"
                  onClick={() => setTestTemplate(template)}
                  disabled={sendTestMutation.isPending}
                  className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded-lg border border-indigo-200 text-xs font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
                >
                  {sendTestMutation.isPending ? 'Sending…' : 'Send test'}
                </button>
                <button type="button"
                  onClick={() => setEditing(template)}
                  className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Edit
                </button>
                <button type="button"
                  onClick={() => setDeleting(template)}
                  className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {lastPage > 1 && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <button type="button" disabled={page <= 1 || isFetching} onClick={() => setPage((v) => Math.max(1, v - 1))}
            className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Previous</button>
          <span>Page {meta.current_page ?? page} of {lastPage}{meta.total != null ? ` · ${meta.total} templates` : ''}</span>
          <button type="button" disabled={page >= lastPage || isFetching} onClick={() => setPage((v) => Math.min(lastPage, v + 1))}
            className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Next</button>
        </div>
      )}

      <TemplateModal
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        onSubmit={createMutation.mutate}
        isLoading={createMutation.isPending}
        error={createMutation.isError ? pushErrorMessage(createMutation.error, 'Failed to create template.') : null}
      />
      <TemplateModal
        isOpen={!!editing}
        initial={editing}
        onClose={closeEditor}
        onSubmit={(payload) => updateMutation.mutate({ id: editing.id, ...payload })}
        isLoading={updateMutation.isPending}
        error={updateMutation.isError && deletedTemplateId == null ? pushErrorMessage(updateMutation.error, 'Failed to update template.') : null}
        deleted={deletedTemplateId != null && String(deletedTemplateId) === String(editing?.id)}
        onDeletedClose={closeEditor}
      />
      <SendTestModal
        template={testTemplate}
        defaultUserId={user?.id ?? ''}
        isLoading={sendTestMutation.isPending}
        onClose={() => { setTestTemplate(null); setTestResult(null); }}
        result={testResult}
        onDismissResult={() => setTestResult(null)}
        onSend={handleSendTest}
      />
      <DeleteConfirmModal
        isOpen={!!deleting}
        templateName={deleting?.name}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleteMutation.mutate(deleting.id)}
        isLoading={deleteMutation.isPending}
      />
    </div>
  );
};

export default AdminPushTemplateManagementPage;
