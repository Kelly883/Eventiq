import React, { useEffect, useState } from 'react';
import { showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { useApiKeysStore, useWebhooksStore, useApiLogsStore } from '../store/developerStores';
import TabContainer from '../components/TabContainer';
import DataTable from '../components/DataTable';
import KeyModal from '../components/KeyModal';
import WebhookForm from '../components/WebhookForm';
import ApiKeyForm from '../components/ApiKeyForm';
import TestWebhookButton from '../components/TestWebhookButton';
import CopyButton from '../components/CopyButton';
import EmptyState from '../components/EmptyState';
import LoadingSkeletons from '../components/LoadingSkeletons';

const TABS = [
  { id: 'api-keys', label: 'API Keys' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'api-logs', label: 'API Logs' },
  { id: 'documentation', label: 'Documentation' },
];

const TAB_HINTS = {
  'api-keys': 'Create a key, then send it in the Authorization: Bearer header to read your events, orders, and tickets over the EventIQ API.',
  webhooks: 'Subscribe one of your endpoint URLs to events — EventIQ sends a JSON POST whenever one of them happens.',
  documentation: 'Authentication, scopes, and webhook events at a glance.',
  'api-logs': 'See which requests your API keys have made, whether they succeeded, and when.',
};

const EVENTS = [
  'order.created',
  'order.updated',
  'ticket.issued',
  'ticket.checked_in',
  'payment.succeeded',
  'payment.failed',
  'refund.processed',
  'event.created',
  'event.updated',
];

const SCOPES = [
  { name: 'events:read', description: 'Read your events and their ticketing setup.' },
  { name: 'orders:read', description: 'Read orders and sales activity.' },
  { name: 'tickets:read', description: 'Read issued tickets and check-in status.' },
];

// Write scopes have no effect yet: the REST v1 and GraphQL surfaces are
// read-only today. They stay visible so the vocabulary is discoverable,
// but they cannot be granted until a mutation surface ships.
const RESERVED_SCOPES = [
  'events:write',
  'orders:write',
  'tickets:write',
];

// PRD 304: toast copy is friendly; raw server text never leaks.
const developerErrorMessage = (err, fallback) => friendlyErrorMessage(err, fallback, {
  403: 'Access Denied. You do not have permission to do that.',
  429: 'Too many requests. Please wait a moment and try again.',
  500: 'Something went wrong. Please try again later.',
});

const formatDate = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
};

const DeveloperPortalPage = () => {
  const [activeTab, setActiveTab] = useState('api-keys');
  const [creatingKeyOpen, setCreatingKeyOpen] = useState(false);
  const [creatingWebhook, setCreatingWebhook] = useState(false);

  // PRD 242: data lives in the developer stores; this page only
  // calls store methods and toasts.
  const keys = useApiKeysStore((state) => state.keys);
  const keysLoading = useApiKeysStore((state) => state.isLoading);
  const keysError = useApiKeysStore((state) => state.error);
  const creatingKey = useApiKeysStore((state) => state.isCreating);
  const newlyCreatedKey = useApiKeysStore((state) => state.newlyCreatedKey);
  const fetchKeys = useApiKeysStore((state) => state.fetchKeys);
  const createKey = useApiKeysStore((state) => state.createKey);
  const revokeKeyAction = useApiKeysStore((state) => state.revokeKey);
  const clearNewKey = useApiKeysStore((state) => state.clearNewKey);
  const clearKeysError = useApiKeysStore((state) => state.clearError);

  const webhooks = useWebhooksStore((state) => state.webhooks);
  const webhooksLoading = useWebhooksStore((state) => state.isLoading);
  const webhooksError = useWebhooksStore((state) => state.error);
  const webhookSubmitting = useWebhooksStore((state) => state.isCreating);
  const newlyCreatedSecret = useWebhooksStore((state) => state.newlyCreatedSecret);
  const fetchWebhooks = useWebhooksStore((state) => state.fetchWebhooks);
  const createWebhook = useWebhooksStore((state) => state.createWebhook);
  const deleteWebhookAction = useWebhooksStore((state) => state.deleteWebhook);
  const clearNewSecret = useWebhooksStore((state) => state.clearNewSecret);
  const clearWebhooksError = useWebhooksStore((state) => state.clearError);

  const logs = useApiLogsStore((state) => state.logs);
  const logsLoading = useApiLogsStore((state) => state.isLoading);
  const logsLoadingMore = useApiLogsStore((state) => state.isLoadingMore);
  const logsError = useApiLogsStore((state) => state.error);
  const logsHasMore = useApiLogsStore((state) => state.hasMore);
  const fetchLogs = useApiLogsStore((state) => state.fetchLogs);
  const loadMoreLogs = useApiLogsStore((state) => state.loadMore);
  const clearLogsError = useApiLogsStore((state) => state.clearError);

  const revealedKey = newlyCreatedKey || newlyCreatedSecret;
  const loading =
    activeTab === 'api-keys' ? keysLoading
    : activeTab === 'webhooks' ? webhooksLoading
    : activeTab === 'api-logs' ? logsLoading
    : false;
  const loadError =
    activeTab === 'api-keys' ? keysError
    : activeTab === 'webhooks' ? webhooksError
    : activeTab === 'api-logs' ? logsError
    : null;

  const dismissLoadError = () => {
    if (activeTab === 'api-keys') clearKeysError();
    if (activeTab === 'webhooks') clearWebhooksError();
    if (activeTab === 'api-logs') clearLogsError();
  };

  const handleLoadMoreLogs = async () => {
    try {
      await loadMoreLogs();
    } catch (err) {
      // PRD 304: notify and keep the logs already on screen.
      showToast('Could not load more logs', developerErrorMessage(err, 'Could not load more logs. Please try again.'), 'error');
    }
  };

  const loadActiveTab = () => {
    // Errors land in the store for the banner; swallow here so the
    // effect does not produce an unhandled rejection.
    if (activeTab === 'api-keys') fetchKeys().catch(() => undefined);
    if (activeTab === 'webhooks') fetchWebhooks().catch(() => undefined);
    if (activeTab === 'api-logs') fetchLogs().catch(() => undefined);
  };

  useEffect(() => {
    loadActiveTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Finding #85: the one-time API key / webhook secret lives in the
  // global store, so leaving the portal without closing the modal
  // used to re-display it on return. Clear both on unmount; the
  // secret is shown once, in the session that created it.
  useEffect(() => () => {
    clearNewKey();
    clearNewSecret();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitCreateKey = async (payload) => {
    try {
      await createKey(payload);
      setCreatingKeyOpen(false);
      showToast('API key created', 'Copy the key now — it will not be shown again.', 'success');
    } catch (err) {
      showToast('Create failed', developerErrorMessage(err, 'Could not create the API key. Please try again.'), 'error');
    }
  };

  const revokeKey = async (key) => {
    if (!window.confirm(`Revoke API key "${key.name}"? Requests using it will stop working.`)) return;
    try {
      await revokeKeyAction(key.id);
      showToast('Key revoked', `"${key.name}" has been revoked.`, 'success');
    } catch (err) {
      showToast('Revoke failed', developerErrorMessage(err, 'Could not revoke the key. Please try again.'), 'error');
    }
  };

  const submitCreateWebhook = async (payload) => {
    try {
      await createWebhook(payload);
      setCreatingWebhook(false);
      showToast('Webhook created', 'Copy the signing secret now — it will not be shown again.', 'success');
    } catch (err) {
      const msg =
        err?.response?.data?.errors?.subscribedEvents?.[0] ||
        developerErrorMessage(err, 'Could not create the webhook. Please try again.');
      showToast('Create failed', msg, 'error');
    }
  };

  // Previously this handler shadowed the imported deleteWebhook and
  // called itself recursively; the store action fixes that.
  const handleDeleteWebhook = async (webhook) => {
    if (!window.confirm(`Delete webhook ${webhook.url}?`)) return;
    try {
      await deleteWebhookAction(webhook.id);
      showToast('Webhook deleted', 'Your endpoint will stop receiving events.', 'success');
    } catch (err) {
      showToast('Delete failed', developerErrorMessage(err, 'Could not delete the webhook. Please try again.'), 'error');
    }
  };

  const closeRevealedKey = () => {
    clearNewKey();
    clearNewSecret();
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-5xl">
        <div className="mb-8">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">Developer Portal</h1>
          <p className="mt-2 text-sm text-slate-500">
            Manage API access and integrations for your organizer account.
          </p>
        </div>

        <TabContainer tabs={TABS} activeTab={activeTab} onChange={setActiveTab} ariaLabel="Developer portal sections">
        {() => (<>
        <div className="mb-6 rounded-lg border border-indigo-100 bg-indigo-50/70 px-4 py-3 text-sm leading-relaxed text-indigo-900">
          <span className="font-semibold">How it works: </span>
          {TAB_HINTS[activeTab]}
        </div>

        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <LoadingSkeletons rows={4} label="Loading developer portal" />
          </div>
        ) : (
          <div>
            {loadError && activeTab !== 'documentation' && (
              <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
                {loadError}{' '}
                <button type="button" className="min-h-[44px] font-semibold underline" onClick={loadActiveTab}>Retry</button>{' '}
                <button type="button" className="min-h-[44px] font-semibold underline" onClick={dismissLoadError}>Dismiss</button>
              </div>
            )}
            {activeTab === 'documentation' && (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-sm leading-relaxed text-slate-700">
                <h2 className="text-lg font-bold text-slate-900">Documentation</h2>
                <p>Authenticate API requests with your key in the <code>Authorization: Bearer &lt;your-key&gt;</code> header. Keys are shown once at creation — store them in a secrets manager, never in client-side code.</p>
                <div>
                  <h3 className="font-semibold text-slate-900">Scopes</h3>
                  <ul className="mt-1 list-disc pl-5">
                    {SCOPES.map((scope) => <li key={scope.name}><code>{scope.name}</code> — {scope.description}</li>)}
                  </ul>
                  <p className="mt-1 text-slate-500">The API is read-only today; write scopes are reserved and cannot be granted yet.</p>
                </div>
                <div>
                  <h3 className="font-semibold text-slate-900">Webhook events</h3>
                  <p className="mt-1">EventIQ POSTs a signed JSON payload to your URL for: {EVENTS.join(', ')}. Verify the signature with your webhook secret, and return a 2xx response quickly — failed deliveries are retried and repeated failures disable the webhook.</p>
                </div>
                <p className="text-slate-500">Use the API Logs tab to see recent requests made with your keys and whether they succeeded.</p>
              </div>
            )}
            {activeTab === 'api-keys' && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4 sm:p-5">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">API Keys</h2>
                    <p className="text-sm text-slate-500">Personal access tokens for the public API.</p>
                    <p className="mt-1 text-xs text-slate-400">
                      Each key acts as your organizer account. There is no OAuth app authorization — to give a third-party
                      service access, create a dedicated key for it and share that key.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreatingKeyOpen(true)}
                    className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
                  >
                    + Create API key
                  </button>
                </div>
                {keys.length === 0 && !keysError ? (
                  <EmptyState
                    title="No API keys yet"
                    description="Create your first key to start building with the EventIQ API."
                    actionLabel="Create your first API key"
                    onAction={() => setCreatingKeyOpen(true)}
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {keys.map((key) => (
                      <div key={key.id} className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="min-w-0 break-words font-semibold text-slate-900">{key.name}</span>
                            <span className="font-mono text-xs text-slate-400">{key.key_prefix}••••••</span>
                            {key.revoked_at && (
                              <span className="px-2 py-0.5 bg-red-100 text-red-700 text-xs font-semibold rounded-full">
                                Revoked
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {(key.scopes || []).map((scope) => {
                              const reserved = RESERVED_SCOPES.includes(scope);
                              return (
                                <span
                                  key={scope}
                                  className={`px-2 py-0.5 text-xs font-medium rounded-full ${
                                    reserved
                                      ? 'bg-slate-100 text-slate-400 line-through'
                                      : 'bg-indigo-50 text-indigo-600'
                                  }`}
                                >
                                  {scope}
                                  {reserved && <span className="ml-1 normal-case not-italic no-underline">· reserved</span>}
                                </span>
                              );
                            })}
                          </div>
                          <p className="mt-1 text-xs text-slate-400">Created {formatDate(key.created_at)} · Last used {key.last_used_at ? formatDate(key.last_used_at) : 'never'}</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                        <CopyButton text={key.key_prefix ?? ''} label="Copy prefix" ariaLabel={`Copy prefix for ${key.name}`} />
                        <button
                          type="button"
                          onClick={() => revokeKey(key)}
                          disabled={Boolean(key.revoked_at)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Revoke
                        </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'webhooks' && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4 sm:p-5">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Webhooks</h2>
                    <p className="text-sm text-slate-500">Receive real-time event notifications at your endpoints.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreatingWebhook(true)}
                    className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
                  >
                    + Add webhook
                  </button>
                </div>
                {webhooks.length === 0 && !webhooksError ? (
                  <EmptyState
                    title="No webhooks yet"
                    description="Register an endpoint to start receiving real-time events."
                    actionLabel="Add your first webhook"
                    onAction={() => setCreatingWebhook(true)}
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {webhooks.map((webhook) => (
                      <div key={webhook.id} className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="min-w-0 truncate font-mono text-sm text-slate-700">{webhook.url}</span>
                            <span
                              className={`px-2 py-0.5 text-xs font-semibold rounded-full ${
                                webhook.status === 'active'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {webhook.status}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-400">Failures: {webhook.failure_count ?? 0}{webhook.last_failure_at ? ` · last failure ${formatDate(webhook.last_failure_at)}` : ''}</p>
                          {webhook.description && (
                            <p className="mt-1 text-xs text-slate-500">{webhook.description}</p>
                          )}
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {(webhook.subscribed_events || []).map((eventName) => (
                              <span key={eventName} className="px-2 py-0.5 bg-slate-100 text-slate-600 text-xs font-medium rounded-full">
                                {eventName}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                        <TestWebhookButton webhookId={webhook.id} />
                        <CopyButton text={webhook.url} label="Copy URL" ariaLabel={`Copy webhook URL ${webhook.url}`} />
                        <button
                          type="button"
                          onClick={() => handleDeleteWebhook(webhook)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50"
                        >
                          Delete
                        </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'api-logs' && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="border-b border-slate-100 p-5">
                  <h2 className="text-lg font-bold text-slate-900">API Logs</h2>
                  <p className="text-sm text-slate-500">Recent activity across your developer integrations.</p>
                </div>
                <DataTable
                  caption="API logs"
                  data={logs}
                  emptyTitle={logsError ? "Could not load API activity" : "No API activity yet"}
                  emptyDescription="Once your integrations call the API, activity will appear here."
                  columns={[
                    { key: 'action', label: 'Action' },
                    { key: 'status', label: 'Status', render: (logEntry) => (
                      <span className={`px-2 py-0.5 text-xs font-semibold rounded-full ${logEntry.status === 'success' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>{logEntry.status}</span>
                    ) },
                    { key: 'path', label: 'Path', render: (logEntry) => `${logEntry.path || logEntry.source || 'developer_portal'} · ${logEntry.ipAddress || '—'}` },
                    { key: 'createdAt', label: 'When', render: (logEntry) => formatDate(logEntry.createdAt) },
                  ]}
                />
                {logsHasMore && (
                  <div className="border-t border-slate-100 p-4 text-center">
                    <button
                      type="button"
                      onClick={handleLoadMoreLogs}
                      disabled={logsLoadingMore}
                      className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {logsLoadingMore ? 'Loading…' : 'Load more logs'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        </>)}
        </TabContainer>
      </div>

      {creatingKeyOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="Create API key" className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
            <ApiKeyForm scopes={SCOPES} reservedScopes={RESERVED_SCOPES} submitting={creatingKey}
              onSubmit={submitCreateKey} onCancel={() => setCreatingKeyOpen(false)} />
            <p className="mt-2 text-xs text-slate-400">
              The EventIQ API is read-only today. Write scopes are reserved for upcoming create/update
              endpoints and cannot be granted yet.
            </p>
          </div>
        </div>
      )}

      {revealedKey && (
        <KeyModal rawKey={revealedKey.rawKey} title={newlyCreatedSecret && !newlyCreatedKey ? 'Your webhook signing secret' : 'Your API key'} onClose={closeRevealedKey} />
      )}

      {creatingWebhook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="Add webhook" className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
            <WebhookForm events={EVENTS} submitting={webhookSubmitting}
              onSubmit={submitCreateWebhook} onCancel={() => setCreatingWebhook(false)} />
            <p className="mt-2 text-xs text-slate-400">
              EventIQ POSTs a JSON payload to your URL whenever one of the selected events happens.
              Payloads are signed with the webhook secret so your server can verify them.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default DeveloperPortalPage;