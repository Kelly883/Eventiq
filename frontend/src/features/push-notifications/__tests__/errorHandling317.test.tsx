import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
    patch: vi.fn(), delete: vi.fn(),
  },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1 }, loading: false }),
}));

// @ts-ignore JS module
import AdminPushTemplateManagementPage, { pushErrorMessage } from '../components/AdminPushTemplateManagementPage';

const err = (status: number, message = 'raw', errors?: Record<string, string[]>) =>
  ({ response: { status, data: { message, errors } } });

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/settings/push-templates']}>
        <Routes><Route path="/admin/settings/push-templates/*" element={<AdminPushTemplateManagementPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('PRD 317 push error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mapping: 403/404-user/422/500/network plain, validation shown', () => {
    expect(pushErrorMessage(err(403, 'SQLSTATE'), 'x')).toMatch(/don't have permission/i);
    expect(pushErrorMessage(err(404, 'nope'), 'x', { notFound: 'User not found. Check the User ID and try again.' }))
      .toMatch(/User not found\. Check the User ID/);
    expect(pushErrorMessage(err(422, 'bad', { title: ['Title must be at most 65 characters'] }), 'x'))
      .toMatch(/Title must be at most 65 characters/);
    expect(pushErrorMessage(err(500, 'SQLSTATE boom'), 'Failed to save template')).not.toMatch(/SQLSTATE/);
    expect(pushErrorMessage(err(500, 'SQLSTATE boom'), 'Failed to save template')).toMatch(/Something went wrong|Failed to save template/);
    expect(pushErrorMessage(new Error('Network Error'), 'Failed to load templates')).toMatch(/Check your internet connection|Failed to load templates/);
  });

  it('load failure: full-screen Failed to load templates + Retry, no raw leak, no list', async () => {
    apiGet.mockRejectedValue(err(500, 'SQLSTATE boom'));
    renderPage();
    expect(await screen.findByText(/Failed to load templates/)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Template/ })).not.toBeInTheDocument();
  });

  it('load 403: Access Denied', async () => {
    apiGet.mockRejectedValue(err(403, 'Forbidden raw'));
    renderPage();
    expect(await screen.findByText(/Access Denied/)).toBeInTheDocument();
  });

  it('send test 404: user-not-found in modal with Retry', async () => {
    const template = { id: 5, name: 'Hi', type: 'custom', title: 'T', body: 'B', isActive: true };
    apiGet.mockResolvedValue({ data: { data: [template], meta: { total: 1, current_page: 1, last_page: 1 } } });
    apiPost.mockRejectedValue(err(404, 'raw not found'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Send test' }));
    fireEvent.change(screen.getByLabelText(/User ID/), { target: { value: '999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Test Notification' }));
    expect(await screen.findByText(/User not found\. Check the User ID and try again\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('PRD 317 template deleted by another admin', () => {
  const template = { id: 5, name: 'Hi', type: 'custom', title: 'T', body: 'B', isActive: true };
  beforeEach(() => vi.clearAllMocks());

  it('save 404: distinct deleted state in modal, list refreshed, no crash', async () => {
    const { api } = await import('../../../lib/api');
    (api as any).patch = vi.fn().mockRejectedValue(err(404, 'raw gone'));
    let listCalls = 0;
    apiGet.mockImplementation(async () => {
      listCalls += 1;
      return { data: { data: listCalls === 1 ? [template] : [], meta: { total: listCalls === 1 ? 1 : 0, current_page: 1, last_page: 1 } } };
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(await screen.findByRole('button', { name: /save|update/i }));
    expect(await screen.findByText('This template was deleted')).toBeInTheDocument();
    expect(screen.getByText(/Another admin deleted/)).toBeInTheDocument();
    expect(screen.queryByText(/raw gone/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to templates' }));
    expect(await screen.findByText(/No push templates found/)).toBeInTheDocument();
    expect(listCalls).toBeGreaterThan(1); // list refreshed after 404
  });
});
