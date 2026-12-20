import React, { useEffect, useState } from 'react';
import { showToast } from '../../../lib/api';
import { fetchApiKeys, createApiKey, revokeApiKey, fetchWebhooks, createWebhook, deleteWebhook, fetchApiLogs } from '../services/developerService';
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
];

const TAB_HINTS = {
  'api-keys': 'Create a key, then send it in the Authorization: Bearer header to read your events, orders, and tickets over the Eventiq API.',
  webhooks: 'Subscribe one of your endpoint URLs to events — Eventiq sends a JSON POST whenever one of them happens.',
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

const formatDate = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
};

const DeveloperPortalPage = () => {
  const [activeTab, setActiveTab] = useState('api-keys');
  const [loading, setLoading] = useState(true);

  const [keys, setKeys] = useState([]);
  const [webhooks, setWebhooks] = useState([]);
  const [logs, setLogs] = useState([]);

  const [creatingKeyOpen, setCreatingKeyOpen] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState(null);

  const [creatingWebhook, setCreatingWebhook] = useState(false);
  const [webhookSubmitting, setWebhookSubmitting] = useState(false);

  const loadKeys = async () => {
    try {
      const res = await fetchApiKeys();
      setKeys(res.data?.data || []);
    } catch (err) {
      showToast('Unable to load API keys', err?.response?.data?.message || 'Something went wrong.', 'warning');
    }
  };

  const loadWebhooks = async () => {
    try {
      const res = await fetchWebhooks();
      setWebhooks(res.data?.data || []);
    } catch (err) {
      showToast('Unable to load webhooks', err?.response?.data?.message || 'Something went wrong.', 'warning');
    }
  };

  const loadLogs = async () => {
    try {
      const res = await fetchApiLogs();
      setLogs(res.data?.data || []);
    } catch (err) {
      showToast('Unable to load API logs', err?.response?.data?.message || 'Something went wrong.', 'warning');
    }
  };

  const loadActiveTab = async () => {
    setLoading(true);
    try {
      if (activeTab === 'api-keys') await loadKeys();
      if (activeTab === 'webhooks') await loadWebhooks();
      if (activeTab === 'api-logs') await loadLogs();
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadActiveTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const submitCreateKey = async (payload) => {
    setCreatingKey(true);
    try {
      const res = await createApiKey(payload);
      setRevealedKey({ name: payload.name, rawKey: res.data.raw_key, key: res.data.api_key });
      setCreatingKeyOpen(false);
      await loadKeys();
      showToast('API key created', 'Copy the key now — it will not be shown again.', 'success');
    } catch (err) {
      showToast('Create failed', err?.response?.data?.message || 'Could not create the API key.', 'error');
    } finally {
      setCreatingKey(false);
    }
  };

  const revokeKey = async (key) => {
    if (!window.confirm(`Revoke API key "${key.name}"? Requests using it will stop working.`)) return;
    try {
      await revokeApiKey(key.id);
      showToast('Key revoked', `"${key.name}" has been revoked.`, 'success');
      await loadKeys();
    } catch (err) {
      showToast('Revoke failed', err?.response?.data?.message || 'Could not revoke the key.', 'error');
    }
  };

  const submitCreateWebhook = async (payload) => {
    setWebhookSubmitting(true);
    try {
      const res = await createWebhook(payload);
      if (res.data?.secret) {
        setRevealedKey({ name: payload.url, rawKey: res.data.secret, key: res.data });
      }
      setCreatingWebhook(false);
      await loadWebhooks();
      showToast('Webhook created', 'Copy the signing secret now — it will not be shown again.', 'success');
    } catch (err) {
      const msg =
        err?.response?.data?.errors?.subscribedEvents?.[0] ||
        err?.response?.data?.message ||
        'Could not create the webhook.';
      showToast('Create failed', msg, 'error');
    } finally {
      setWebhookSubmitting(false);
    }
  };

  const deleteWebhook = async (webhook) => {
    if (!window.confirm(`Delete webhook ${webhook.url}?`)) return;
    try {
      await deleteWebhook(webhook.id);
      showToast('Webhook deleted', 'Your endpoint will stop receiving events.', 'success');
      await loadWebhooks();
    } catch (err) {
      showToast('Delete failed', err?.response?.data?.message || 'Could not delete the webhook.', 'error');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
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
            {activeTab === 'api-keys' && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 p-5">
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
                {keys.length === 0 ? (
                  <EmptyState
                    title="No API keys yet"
                    description="Create your first key to start building with the Eventiq API."
                    actionLabel="Create your first API key"
                    onAction={() => setCreatingKeyOpen(true)}
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {keys.map((key) => (
                      <div key={key.id} className="flex items-center justify-between gap-4 p-5">
                        <div>
                          <div className="flex items-center gap-3">
                            <span className="font-semibold text-slate-900">{key.name}</span>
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
                          <p className="mt-1 text-xs text-slate-400">Created {formatDate(key.created_at)}</p>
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
                <div className="flex items-center justify-between border-b border-slate-100 p-5">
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
                {webhooks.length === 0 ? (
                  <EmptyState
                    title="No webhooks yet"
                    description="Register an endpoint to start receiving real-time events."
                    actionLabel="Add your first webhook"
                    onAction={() => setCreatingWebhook(true)}
                  />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {webhooks.map((webhook) => (
                      <div key={webhook.id} className="flex items-center justify-between gap-4 p-5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-sm text-slate-700 truncate">{webhook.url}</span>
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
                          onClick={() => deleteWebhook(webhook)}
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
                  emptyTitle="No API activity yet"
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
              The Eventiq API is read-only today. Write scopes are reserved for upcoming create/update
              endpoints and cannot be granted yet.
            </p>
          </div>
        </div>
      )}

      {revealedKey && (
        <KeyModal rawKey={revealedKey.rawKey} onClose={() => setRevealedKey(null)} />
      )}

      {creatingWebhook && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="Add webhook" className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
            <WebhookForm events={EVENTS} submitting={webhookSubmitting}
              onSubmit={submitCreateWebhook} onCancel={() => setCreatingWebhook(false)} />
            <p className="mt-2 text-xs text-slate-400">
              Eventiq POSTs a JSON payload to your URL whenever one of the selected events happens.
              Payloads are signed with the webhook secret so your server can verify them.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default DeveloperPortalPage;