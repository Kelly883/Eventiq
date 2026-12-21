import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, Routes, Route, Link } from 'react-router-dom';

// jsdom's AbortSignal is not undici's; data-router internals construct a
// Request. No loaders/actions here, so a minimal stand-in is enough
// (same pattern as useUnsavedChangesBlocker.test.tsx).
class TestRequest {
  url: string;
  signal?: AbortSignal;
  method: string;
  constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
    this.url = String(input);
    this.signal = init.signal ?? undefined;
    this.method = init.method ?? 'GET';
  }
}
globalThis.Request = TestRequest as unknown as typeof Request;

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin-1' }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JS pages
import AdminEmailTemplateManagementPage from '../pages/AdminEmailTemplateManagementPage';
// @ts-ignore
import AdminPushTemplateManagementPage from '../../push-notifications/components/AdminPushTemplateManagementPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Data router (single splat, as in main.jsx): the email-templates page
  // uses useBlocker for unsaved changes (PRD 247), which requires it.
  const router = createMemoryRouter([{ path: '*', element: ui }], {
    initialEntries: ['/admin/settings/email-templates'],
  });
  return render(
    <QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>,
  );
};

const emailTemplates = [
  {
    id: 1, name: 'Welcome', type: 'welcome_email', subject: 'Hi', isActive: true,
    mjmlBody: '<mjml><mj-body><mj-text>Welcome</mj-text></mj-body></mjml>',
  },
  {
    id: 2, name: 'Reminder', type: 'event_reminder', subject: 'Soon', isActive: false,
    mjmlBody: '<mjml><mj-body><mj-text>Reminder</mj-text></mj-body></mjml>',
  },
];

describe('AdminEmailTemplateManagementPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockResolvedValue({
      data: { success: true, data: emailTemplates, meta: { total: 21, per_page: 20, current_page: 1, last_page: 2 } },
    });
    mockedApi.patch.mockImplementation((_url: string, payload: any) => Promise.resolve({
      data: { data: { ...emailTemplates[0], isActive: payload.isActive ?? true } },
    }));
    mockedApi.post.mockResolvedValue({ data: { success: true, message: 'Test email queued' } });
  });

  it('loads /admin/email-templates paginated, syncs editor on selection, previews sandboxed', async () => {
    const { container } = wrap(<AdminEmailTemplateManagementPage />);
    expect((await screen.findAllByText('Welcome')).length).toBeGreaterThan(0);
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/email-templates', { params: { page: 1 } });

    const editor = await screen.findByLabelText('MJML source') as HTMLTextAreaElement;
    expect(editor.value).toContain('Welcome');

    fireEvent.click(screen.getByText('Reminder'));
    await waitFor(() => expect((screen.getByLabelText('MJML source') as HTMLTextAreaElement).value)
      .toContain('Reminder'));

    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('sandbox')).toBe('');
    expect(frame?.getAttribute('srcdoc')).toContain('Reminder');
    expect(container.querySelector('[dangerouslysetinnerhtml]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/email-templates', {
      params: { page: 2 },
    }));
  });

  it('saves via PATCH mjml_body, toggles is_active, send-test payload deduped', async () => {
    wrap(<AdminEmailTemplateManagementPage />);
    const editor = await screen.findByLabelText('MJML source');
    fireEvent.change(editor, { target: { value: '<mjml><mj-body><mj-text>Edited</mj-text></mj-body></mjml>' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith('/admin/email-templates/1', {
      name: 'Welcome', type: 'welcome_email', subject: 'Hi',
      mjml_body: '<mjml><mj-body><mj-text>Edited</mj-text></mj-body></mjml>',
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Active' }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith('/admin/email-templates/1', {
      is_active: false, isActive: false,
    }));

    fireEvent.click(screen.getByRole('button', { name: /Send Test Email/i }));
    fireEvent.change(screen.getByPlaceholderText('test@example.com'), { target: { value: 'a@b.com' } });
    const sendButtons = screen.getAllByRole('button', { name: /Send Test Email/i });
    const submit = sendButtons[sendButtons.length - 1];
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/email-templates/send-test', {
      template_id: 1, recipient_email: 'a@b.com',
    }));
    expect(mockedApi.post.mock.calls.filter(([url]: any[]) => url === '/admin/email-templates/send-test'))
      .toHaveLength(1);
  });

  it('PRD 234: late detail fetch does not overwrite edits; stale selection ignored', async () => {
    let resolveDetail2: (v: any) => void = () => {};
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/email-templates/2') return new Promise((res) => { resolveDetail2 = res; });
      if (url.startsWith('/admin/email-templates/')) {
        const id = Number(url.split('/').pop());
        return Promise.resolve({ data: { data: emailTemplates.find((t) => t.id === id) } });
      }
      return Promise.resolve({ data: { success: true, data: emailTemplates, meta: { total: 2, per_page: 20, current_page: 1, last_page: 1 } } });
    });
    wrap(<AdminEmailTemplateManagementPage />);
    const editor = await screen.findByLabelText('MJML source') as HTMLTextAreaElement;
    fireEvent.click(screen.getByText('Reminder'));
    await waitFor(() => expect((screen.getByLabelText('MJML source') as HTMLTextAreaElement).value).toContain('Reminder'));
    fireEvent.change(screen.getByLabelText('MJML source'), { target: { value: '<mjml>my edit</mjml>' } });
    resolveDetail2({ data: { data: { ...emailTemplates[1], mjmlBody: '<mjml>server detail</mjml>' } } });
    await waitFor(() => expect(screen.queryByText(/Loading template details/)).not.toBeInTheDocument());
    expect((screen.getByLabelText('MJML source') as HTMLTextAreaElement).value).toBe('<mjml>my edit</mjml>');
  });

  it('247: navigating away with unsaved edits asks; cancel stays, confirm leaves', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{
        path: '*',
        element: (
          <Routes>
            <Route
              path="/admin/settings/email-templates"
              element={(
                <>
                  <Link to="/admin">Admin home</Link>
                  <AdminEmailTemplateManagementPage />
                </>
              )}
            />
            <Route path="/admin" element={<div>Admin dashboard</div>} />
          </Routes>
        ),
      }],
      { initialEntries: ['/admin/settings/email-templates'] },
    );
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    const editor = await screen.findByLabelText('MJML source') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '<mjml>unsaved edit</mjml>' } });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('link', { name: 'Admin home' }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledWith('You have unsaved changes. Leave without saving?'));
    expect(screen.queryByText('Admin dashboard')).toBeNull();
    expect(screen.getByLabelText('MJML source')).toBeInTheDocument();

    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByRole('link', { name: 'Admin home' }));
    expect(await screen.findByText('Admin dashboard')).toBeInTheDocument();
    confirmSpy.mockRestore();
  });

  it('searches server-side with filter[search]', async () => {
    wrap(<AdminEmailTemplateManagementPage />);
    expect((await screen.findAllByText('Welcome')).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText('Search templates...'), { target: { value: 'welcome' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/email-templates', {
      params: { page: 1, filter: { search: 'welcome' } },
    }));
  });
});

describe('AdminPushTemplateManagementPage', () => {
  const pushTemplates = [{
    id: 3, name: 'Order Confirmation', type: 'order_confirmation',
    title: 'Order Confirmed', body: 'Your order is confirmed', isActive: true,
  }];

  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockResolvedValue({
      data: { data: pushTemplates, meta: { total: 21, current_page: 1, last_page: 2 } },
    });
    mockedApi.patch.mockResolvedValue({ data: { data: { ...pushTemplates[0], isActive: false } } });
    mockedApi.post.mockResolvedValue({ data: { success: true, message: 'queued' } });
  });

  it('PATCH toggle isActive, send-test to current user, pagination + search params', async () => {
    wrap(<AdminPushTemplateManagementPage />);
    expect((await screen.findAllByText('Order Confirmation')).length).toBeGreaterThan(0);
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/push-templates', { params: { page: 1 } });

    fireEvent.click(screen.getByRole('button', { name: /Active/i }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith('/admin/push-templates/3', {
      is_active: false, isActive: false,
    }));
    expect(mockedApi.put).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Send test/i }));
    // PRD 208 modal: User ID defaults to the current admin.
    expect((await screen.findByLabelText('User ID') as HTMLInputElement).value).toBe('admin-1');
    fireEvent.click(screen.getByRole('button', { name: 'Send Test Notification' }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/push-templates/send-test', {
      user_id: 'admin-1', title: 'Order Confirmed', body: 'Your order is confirmed',
    }));

    fireEvent.change(screen.getByPlaceholderText('Search templates…'), { target: { value: 'order' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/push-templates', {
      params: { page: 1, search: 'order' },
    }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/push-templates', {
      params: { page: 2, search: 'order' },
    }));
  });
  it('PRD 235: failed test push result stays visible and dismissable', async () => {
    mockedApi.post.mockRejectedValue({ response: { status: 422, data: { message: 'No devices registered' } } });
    wrap(<AdminPushTemplateManagementPage />);
    expect((await screen.findAllByText('Order Confirmation')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Send test/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send Test Notification' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No devices registered');
    // Modal did not vanish on failure; dismiss clears only the result.
    expect(screen.getByLabelText('User ID')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
