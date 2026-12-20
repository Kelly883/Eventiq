import { describe, it, expect, vi, beforeEach } from 'vitest';

const svc = {
  fetchApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  fetchWebhooks: vi.fn(),
  createWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  fetchApiLogs: vi.fn(),
  testWebhook: vi.fn(),
};
vi.mock('../../services/developerService', () => ({
  fetchApiKeys: (...a: unknown[]) => svc.fetchApiKeys(...a),
  createApiKey: (...a: unknown[]) => svc.createApiKey(...a),
  revokeApiKey: (...a: unknown[]) => svc.revokeApiKey(...a),
  fetchWebhooks: (...a: unknown[]) => svc.fetchWebhooks(...a),
  createWebhook: (...a: unknown[]) => svc.createWebhook(...a),
  deleteWebhook: (...a: unknown[]) => svc.deleteWebhook(...a),
  fetchApiLogs: (...a: unknown[]) => svc.fetchApiLogs(...a),
  testWebhook: (...a: unknown[]) => svc.testWebhook(...a),
}));

import { useApiKeysStore, useWebhooksStore, useApiLogsStore } from '../developerStores';

describe('step 242 developer stores', () => {
  beforeEach(() => {
    Object.values(svc).forEach((fn) => fn.mockReset());
    useApiKeysStore.getState().resetStore();
    useWebhooksStore.getState().resetStore();
    useApiLogsStore.getState().resetStore();
  });

  it('api keys: fetch, create shows raw key once, clear, revoke marks+refreshes', async () => {
    svc.fetchApiKeys.mockResolvedValue({ data: { data: [{ id: 1, name: 'CI' }] } });
    await useApiKeysStore.getState().fetchKeys();
    expect(useApiKeysStore.getState().keys).toHaveLength(1);
    expect(useApiKeysStore.getState().isLoading).toBe(false);

    svc.createApiKey.mockResolvedValue({
      data: { raw_key: 'evt_live_secret', api_key: { id: 2, name: 'New' } },
    });
    svc.fetchApiKeys.mockResolvedValue({
      data: { data: [{ id: 1, name: 'CI' }, { id: 2, name: 'New' }] },
    });
    await useApiKeysStore.getState().createKey('New', ['events:read']);
    expect(svc.createApiKey).toHaveBeenCalledWith({ name: 'New', scopes: ['events:read'] });
    let state = useApiKeysStore.getState();
    expect(state.newlyCreatedKey?.rawKey).toBe('evt_live_secret');
    expect(state.keys).toHaveLength(2);

    state.clearNewKey();
    expect(useApiKeysStore.getState().newlyCreatedKey).toBeNull();

    svc.revokeApiKey.mockResolvedValue({ data: {} });
    svc.fetchApiKeys.mockResolvedValue({
      data: { data: [{ id: 1, name: 'CI', revoked_at: '2026-12-20T00:00:00Z' }, { id: 2, name: 'New' }] },
    });
    await useApiKeysStore.getState().revokeKey(1);
    expect(svc.revokeApiKey).toHaveBeenCalledWith(1);
    state = useApiKeysStore.getState();
    expect(state.keys[0].revoked_at).toBeTruthy();
  });

  it('api keys: errors set error state and rethrow, list untouched', async () => {
    svc.fetchApiKeys.mockRejectedValue({ response: { data: { message: 'Keys unavailable' } } });
    await expect(useApiKeysStore.getState().fetchKeys()).rejects.toBeTruthy();
    const state = useApiKeysStore.getState();
    expect(state.error).toMatch(/unable to load/i);
    expect(state.keys).toEqual([]);
    expect(state.isLoading).toBe(false);
  });

  it('webhooks: fetch, create captures one-time secret, test payload, delete', async () => {
    svc.fetchWebhooks.mockResolvedValue({ data: { data: [{ id: 5, url: 'https://a.test/hook' }] } });
    await useWebhooksStore.getState().fetchWebhooks();
    expect(useWebhooksStore.getState().webhooks).toHaveLength(1);

    svc.createWebhook.mockResolvedValue({
      data: { id: 6, url: 'https://b.test/hook', secret: 'whsec_once' },
    });
    svc.fetchWebhooks.mockResolvedValue({
      data: { data: [{ id: 5, url: 'https://a.test/hook' }, { id: 6, url: 'https://b.test/hook' }] },
    });
    await useWebhooksStore.getState().createWebhook('https://b.test/hook', ['order.created']);
    expect(svc.createWebhook).toHaveBeenCalledWith({
      url: 'https://b.test/hook',
      subscribedEvents: ['order.created'],
    });
    let state = useWebhooksStore.getState();
    expect(state.newlyCreatedSecret?.rawKey).toBe('whsec_once');
    expect(state.webhooks).toHaveLength(2);
    state.clearNewSecret();
    expect(useWebhooksStore.getState().newlyCreatedSecret).toBeNull();

    svc.testWebhook.mockResolvedValue({ data: { success: true, status_code: 200 } });
    const result = await useWebhooksStore.getState().sendTestPayload(6);
    expect(result.success).toBe(true);
    // Test payload does not modify the list.
    expect(useWebhooksStore.getState().webhooks).toHaveLength(2);

    svc.deleteWebhook.mockResolvedValue({ data: {} });
    svc.fetchWebhooks.mockResolvedValue({ data: { data: [{ id: 5, url: 'https://a.test/hook' }] } });
    await useWebhooksStore.getState().deleteWebhook(6);
    expect(svc.deleteWebhook).toHaveBeenCalledWith(6);
    state = useWebhooksStore.getState();
    expect(state.webhooks.map((w) => w.id)).toEqual([5]);
  });

  it('webhooks: create validation error surfaces subscribedEvents message', async () => {
    svc.createWebhook.mockRejectedValue({
      response: { data: { errors: { subscribedEvents: ['Pick a valid event'] } } },
    });
    await expect(
      useWebhooksStore.getState().createWebhook({ url: 'https://x.test', subscribedEvents: ['nope'] }),
    ).rejects.toBeTruthy();
    expect(useWebhooksStore.getState().error).toBe('Pick a valid event');
  });

  it('api logs: page pagination, loadMore appends de-duplicated, hasMore ends', async () => {
    svc.fetchApiLogs.mockResolvedValueOnce({
      data: {
        data: [{ id: 3 }, { id: 2 }],
        meta: { current_page: 1, last_page: 2, per_page: 2, total: 3 },
      },
    });
    await useApiLogsStore.getState().fetchLogs();
    expect(svc.fetchApiLogs).toHaveBeenCalledWith(1);
    let state = useApiLogsStore.getState();
    expect(state.logs.map((l) => l.id)).toEqual([3, 2]);
    expect(state.hasMore).toBe(true);
    expect(state.total).toBe(3);

    // Row 2 repeats across the page boundary (new log shifted rows).
    svc.fetchApiLogs.mockResolvedValueOnce({
      data: {
        data: [{ id: 2 }, { id: 1 }],
        meta: { current_page: 2, last_page: 2, per_page: 2, total: 3 },
      },
    });
    await state.loadMore();
    expect(svc.fetchApiLogs).toHaveBeenLastCalledWith(2);
    state = useApiLogsStore.getState();
    expect(state.logs.map((l) => l.id)).toEqual([3, 2, 1]);
    expect(state.hasMore).toBe(false);

    // No more pages: loadMore is a no-op.
    await state.loadMore();
    expect(svc.fetchApiLogs).toHaveBeenCalledTimes(2);
  });

  it('api logs: loadMore failure keeps existing logs and sets error', async () => {
    svc.fetchApiLogs.mockResolvedValueOnce({
      data: { data: [{ id: 9 }], meta: { current_page: 1, last_page: 3, total: 30 } },
    });
    await useApiLogsStore.getState().fetchLogs();
    svc.fetchApiLogs.mockRejectedValueOnce({ response: { data: { message: 'Logs down' } } });
    await expect(useApiLogsStore.getState().loadMore()).rejects.toBeTruthy();
    const state = useApiLogsStore.getState();
    expect(state.logs.map((l) => l.id)).toEqual([9]);
    expect(state.error).toMatch(/unable to load/i);
    expect(state.isLoadingMore).toBe(false);
  });
});
