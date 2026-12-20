import { api } from '../../../lib/api';

/** Developer portal API client (organizer-scoped, bearer auth via api). */
export const fetchApiKeys = () => api.get('/developer/api-keys');
export const createApiKey = (payload) => api.post('/developer/api-keys', payload);
export const revokeApiKey = (keyId) => api.delete(`/developer/api-keys/${encodeURIComponent(keyId)}`);
export const fetchWebhooks = () => api.get('/developer/webhooks');
export const createWebhook = (payload) => api.post('/developer/webhooks', payload);
export const deleteWebhook = (webhookId) => api.delete(`/developer/webhooks/${encodeURIComponent(webhookId)}`);
export const fetchApiLogs = () => api.get('/developer/api-logs');

export const testWebhook = (webhookId) => api.post(`/developer/webhooks/${encodeURIComponent(webhookId)}/test`);
