import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../lib/api', () => ({ showToast: vi.fn() }));
vi.mock('../services/developerService', () => ({
  fetchApiKeys: vi.fn(), createApiKey: vi.fn(), revokeApiKey: vi.fn(),
  fetchWebhooks: vi.fn(), createWebhook: vi.fn(), deleteWebhook: vi.fn(),
  fetchApiLogs: vi.fn(), testWebhook: vi.fn(),
}));
// @ts-ignore JS service
import { fetchApiKeys } from '../services/developerService';
// @ts-ignore JSX page
import DeveloperPortalPage from '../pages/DeveloperPortalPage';
const mocked = fetchApiKeys as unknown as ReturnType<typeof vi.fn>;

describe('step 215 developer portal', () => {
  beforeEach(() => vi.clearAllMocks());
  it('shows last-used and a Documentation tab with scopes/events', async () => {
    mocked.mockResolvedValue({ data: { data: [{ id: 1, name: 'CI key', key_prefix: 'evt_live_ab', scopes: ['events:read'], created_at: '2026-12-01T00:00:00Z', last_used_at: '2026-12-19T00:00:00Z' }] } });
    render(<DeveloperPortalPage />);
    expect(await screen.findByText(/Last used/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Documentation' }));
    expect(await screen.findByRole('heading', { name: 'Documentation' })).toBeInTheDocument();
    expect(screen.getByText(/order\.created/)).toBeInTheDocument();
    expect(screen.getByText(/read-only today/)).toBeInTheDocument();
  });
  it('load failure shows error banner with Retry, not a misleading empty state alone', async () => {
    mocked.mockRejectedValue({ response: { data: { message: 'Keys unavailable' } } });
    render(<DeveloperPortalPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Keys unavailable');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
