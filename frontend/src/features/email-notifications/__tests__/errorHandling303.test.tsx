import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

class TestRequest {
  url: string; signal?: AbortSignal; method: string;
  constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
    this.url = String(input); this.signal = init.signal ?? undefined; this.method = init.method ?? 'GET';
  }
}
globalThis.Request = TestRequest as unknown as typeof Request;

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), showToastWithAction: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: mocks.showToast, showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin-1', email: 'a@example.com' }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JSX page
import AdminEmailTemplateManagementPage from '../pages/AdminEmailTemplateManagementPage';
// @ts-ignore JSX component
import TemplateEditor from '../components/TemplateEditor';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const TEMPLATES = [
  { id: 1, name: 'Welcome', type: 'welcome_email', subject: 'Hi', isActive: true, mjmlBody: '<mjml><mj-body><mj-text>Welcome</mj-text></mj-body></mjml>' },
  { id: 2, name: 'Reminder', type: 'event_reminder', subject: 'Soon', isActive: false, mjmlBody: '<mjml><mj-body><mj-text>Reminder</mj-text></mj-body></mjml>' },
];
const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: ui }], {
    initialEntries: ['/admin/settings/email-templates'],
  });
  return render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
};
const listOk = () => Promise.resolve({
  data: { success: true, data: TEMPLATES, meta: { total: 2, per_page: 20, current_page: 1, last_page: 1 } },
});

describe('PRD 303 email template error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/email-templates') return listOk();
      const t = TEMPLATES.find((x) => url.endsWith(`/${x.id}`));
      return Promise.resolve({ data: { data: t } });
    });
    mockedApi.patch.mockResolvedValue({ data: { data: TEMPLATES[0] } });
    mockedApi.post.mockResolvedValue({ data: { success: true } });
    mockedApi.delete.mockResolvedValue({ data: {} });
  });

  it('initial load 500 shows friendly banner with Retry, no raw server text', async () => {
    mockedApi.get.mockRejectedValue({
      response: { status: 500, data: { message: 'SQLSTATE[42P01] boom' } },
      message: 'Request failed with status code 500',
    });
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByText(/Something went wrong\. Please try again later\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('403 shows Access Denied with link back to admin dashboard', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByText(/Access Denied/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /admin dashboard/i })).toBeInTheDocument();
  });

  it('selecting a template whose detail fails keeps the previous template and notifies', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/email-templates') return listOk();
      if (url.endsWith('/2')) return Promise.reject(new Error('Network Error'));
      return Promise.resolve({ data: { data: TEMPLATES[0] } });
    });
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Reminder'));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/Failed to load template\. Please try again\./i), 'error'));
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
  });

  it('save failure toasts friendly message with Retry and keeps edits', async () => {
    mockedApi.patch.mockRejectedValue({
      response: { status: 500, data: { message: 'SQLSTATE boom' } },
      message: 'Request failed with status code 500',
    });
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    const nameInput = screen.getByLabelText(/template name/i);
    fireEvent.change(nameInput, { target: { value: 'Welcome v2' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/Something went wrong/i), 'error', 'Retry', expect.any(Function)));
    expect((screen.getByLabelText(/template name/i) as HTMLInputElement).value).toBe('Welcome v2');
  });

  it('delete failure toasts exact message and template stays in list', async () => {
    mockedApi.delete.mockRejectedValue(new Error('Network Error'));
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    const confirmButtons = await screen.findAllByRole('button', { name: /^delete$/i });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), 'Failed to delete template. Please try again.', 'error'));
    expect(screen.getAllByText('Welcome').length).toBeGreaterThan(0);
  });

  it('create failure keeps the form populated', async () => {
    mockedApi.post.mockRejectedValue({
      response: { status: 422, data: { message: 'The type has already been taken.', errors: { type: ['The type has already been taken.'] } } },
    });
    wrap(<AdminEmailTemplateManagementPage />);
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /create template/i }));
    fireEvent.change(screen.getByPlaceholderText(/e\.g\., Welcome Email/i), { target: { value: 'Promo' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\., Welcome to/i), { target: { value: 'Sale!' } });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\., welcome_email/i), { target: { value: 'promo' } });
    const submit = screen.getAllByRole('button', { name: /create template/i });
    fireEvent.click(submit[submit.length - 1]);
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/already been taken/i), 'error'));
    expect((screen.getByPlaceholderText(/e\.g\., Welcome Email/i) as HTMLInputElement).value).toBe('Promo');
  });

  it('editor inline validation: empty name/subject/body block save', async () => {
    const onSave = vi.fn();
    const editor = (content: string) => (
      <TemplateEditor
        template={{ id: 1, name: 'Welcome', type: 'welcome_email', subject: 'Hi' }}
        content={content}
        onChange={vi.fn()} onSave={onSave}
      />
    );
    const { rerender } = render(editor('<mjml><mj-body><mj-text>Hi</mj-text></mj-body></mjml>'));
    fireEvent.change(screen.getByLabelText(/template name/i), { target: { value: '  ' } });
    fireEvent.change(screen.getByLabelText(/^subject$/i), { target: { value: '' } });
    rerender(editor('   ')); // page owns content state; clearing the body flows back as prop
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Template name is required.')).toBeInTheDocument();
    expect(screen.getByText('Subject is required.')).toBeInTheDocument();
    expect(screen.getByText('Email body cannot be empty.')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});
