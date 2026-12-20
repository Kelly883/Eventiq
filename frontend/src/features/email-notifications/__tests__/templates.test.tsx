import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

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
  return render(
    <QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>,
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
});
