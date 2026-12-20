import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('../../../lib/api', () => ({ showToast: mocks.showToast }));
vi.mock('../services/developerService', () => ({
  fetchApiKeys: vi.fn(), createApiKey: vi.fn(), revokeApiKey: vi.fn(),
  fetchWebhooks: vi.fn(), createWebhook: vi.fn(), deleteWebhook: vi.fn(),
  fetchApiLogs: vi.fn(), testWebhook: vi.fn(),
}));

// @ts-ignore JS service
import * as svc from '../services/developerService';
// @ts-ignore JSX page
import DeveloperPortalPage from '../pages/DeveloperPortalPage';
// @ts-ignore JSX component
import WebhookForm from '../components/WebhookForm';
import { useApiKeysStore, useWebhooksStore, useApiLogsStore } from '../store/developerStores';

const m = svc as unknown as Record<string, ReturnType<typeof vi.fn>>;
const KEY = { id: 1, name: 'CI key', key_prefix: 'evt_live_ab', scopes: ['events:read'], created_at: '2026-12-01T00:00:00Z', last_used_at: null };

describe('PRD 304 developer portal error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useApiKeysStore.getState().resetStore();
    useWebhooksStore.getState().resetStore();
    useApiLogsStore.getState().resetStore();
    m.fetchApiKeys.mockResolvedValue({ data: { data: [KEY] } });
    m.fetchWebhooks.mockResolvedValue({ data: { data: [] } });
    m.fetchApiLogs.mockResolvedValue({ data: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } } });
  });

  it('500 load failure shows friendly banner (no server text), keeps loaded keys, dismissible', async () => {
    const { rerender } = render(<DeveloperPortalPage />);
    expect(await screen.findByText('CI key')).toBeInTheDocument();
    m.fetchApiKeys.mockRejectedValue({
      response: { status: 500, data: { message: 'SQLSTATE[42P01] boom' } },
      message: 'Request failed with status code 500',
    });
    // Switch away and back to trigger a refetch that fails.
    fireEvent.click(screen.getByRole('tab', { name: 'Webhooks' }));
    fireEvent.click(screen.getByRole('tab', { name: 'API Keys' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Something went wrong/i);
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByText('CI key')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    rerender(<DeveloperPortalPage />);
  });

  it('403 load failure shows Access Denied in the banner', async () => {
    m.fetchApiKeys.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    render(<DeveloperPortalPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Access Denied/i);
  });

  it('revoke failure toasts friendly message and keeps the key', async () => {
    m.revokeApiKey.mockRejectedValue({
      response: { status: 500, data: { message: 'SQLSTATE boom' } },
      message: 'Request failed with status code 500',
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<DeveloperPortalPage />);
    expect(await screen.findByText('CI key')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^revoke$/i }));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      'Revoke failed', expect.stringMatching(/Something went wrong/i), 'error'));
    expect(screen.getByText('CI key')).toBeInTheDocument();
    expect(screen.queryByText('Revoked')).not.toBeInTheDocument();
  });

  it('webhook form rejects http URLs inline (https only)', async () => {
    const onSubmit = vi.fn();
    render(<WebhookForm events={['order.created']} onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/endpoint url/i), { target: { value: 'http://example.com/hook' } });
    fireEvent.click(screen.getByRole('button', { name: /create webhook/i }));
    expect(await screen.findByText(/https/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('loading more logs failure notifies and keeps existing logs', async () => {
    const log = { id: 1, action: 'GET /events', status: 'success', path: '/events', ipAddress: '1.2.3.4', createdAt: '2026-12-19T00:00:00Z' };
    m.fetchApiLogs
      .mockResolvedValueOnce({ data: { data: [log], meta: { current_page: 1, last_page: 2, total: 2 } } })
      .mockRejectedValueOnce(new Error('Network Error'));
    render(<DeveloperPortalPage />);
    fireEvent.click(screen.getByRole('tab', { name: 'API Logs' }));
    expect(await screen.findByText(/GET \/events/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /load more logs/i }));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/logs/i), 'error'));
    expect(screen.getByText(/GET \/events/)).toBeInTheDocument();
  });
});
