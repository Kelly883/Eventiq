import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
    delete: (...a: unknown[]) => apiDelete(...a),
  },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS service
import {
  fetchApiKeys, createApiKey, revokeApiKey,
  fetchWebhooks, createWebhook, deleteWebhook,
  fetchApiLogs, testWebhook,
} from '../services/developerService';

describe('step 330 developer portal testing gaps', () => {
  beforeEach(() => { apiGet.mockReset(); apiPost.mockReset(); apiDelete.mockReset(); });

  it('api keys + webhooks hit the developer endpoints with payloads intact', async () => {
    apiGet.mockResolvedValue({ data: { data: [] } });
    apiPost.mockResolvedValue({ data: {} });
    apiDelete.mockResolvedValue({ data: {} });

    await fetchApiKeys();
    expect(apiGet).toHaveBeenCalledWith('/developer/api-keys');

    await createApiKey({ name: 'CI', scopes: ['events:read'] });
    expect(apiPost).toHaveBeenCalledWith('/developer/api-keys', { name: 'CI', scopes: ['events:read'] });

    await fetchWebhooks();
    expect(apiGet).toHaveBeenCalledWith('/developer/webhooks');

    await createWebhook({ url: 'https://example.com/hook', subscribedEvents: ['order.created'] });
    expect(apiPost).toHaveBeenCalledWith('/developer/webhooks', { url: 'https://example.com/hook', subscribedEvents: ['order.created'] });
  });

  it('ids are URL-encoded so a crafted id cannot escape its path segment', async () => {
    apiDelete.mockResolvedValue({ data: {} });
    apiPost.mockResolvedValue({ data: {} });

    await revokeApiKey('7/../webhooks/9');
    expect(apiDelete).toHaveBeenCalledWith('/developer/api-keys/7%2F..%2Fwebhooks%2F9');

    await deleteWebhook('a b?x=1');
    expect(apiDelete).toHaveBeenCalledWith('/developer/webhooks/a%20b%3Fx%3D1');

    await testWebhook(42);
    expect(apiPost).toHaveBeenCalledWith('/developer/webhooks/42/test');
  });

  it('api logs are page-paginated (page param, default first page)', async () => {
    apiGet.mockResolvedValue({ data: { data: [], meta: { current_page: 1, last_page: 1 } } });

    await fetchApiLogs();
    expect(apiGet).toHaveBeenCalledWith('/developer/api-logs', { params: { page: 1 } });

    await fetchApiLogs(3);
    expect(apiGet).toHaveBeenCalledWith('/developer/api-logs', { params: { page: 3 } });
  });
});
