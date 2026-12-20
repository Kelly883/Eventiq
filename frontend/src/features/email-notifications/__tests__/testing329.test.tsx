import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS hook
import { useEmailTemplates, fetchEmailTemplateDetail, templateBodyPayload, toEditorTemplate } from '../hooks/useEmailTemplates';

describe('step 329 email template testing gaps', () => {
  beforeEach(() => apiGet.mockReset());

  it('body payload: MJML source goes to mjml_body, HTML to html_body', () => {
    expect(templateBodyPayload('<mjml><mj-body>hi</mj-body></mjml>')).toEqual({ mjml_body: '<mjml><mj-body>hi</mj-body></mjml>' });
    expect(templateBodyPayload('<p>hi</p>')).toEqual({ html_body: '<p>hi</p>' });
  });

  it('editor mapping derives key/status/content from the resource', () => {
    const mapped = toEditorTemplate({ id: 1, type: 'welcome', isActive: true, htmlBody: '<p>x</p>' });
    expect(mapped.key).toBe('welcome');
    expect(mapped.status).toBe('active');
    expect(mapped.content).toBe('<p>x</p>');
    expect(toEditorTemplate({ id: 2, type: 'reset', is_active: false }).status).toBe('draft');
  });

  it('hook fetches with filter params, maps rows, refetch reloads', async () => {
    apiGet.mockResolvedValue({ data: { data: [{ id: 1, type: 'welcome', isActive: true }], meta: { total: 1 } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = function Wrapper({ children }: { children: React.ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
    const { result } = renderHook(
      () => useEmailTemplates({ page: 2, search: ' wel ', isActive: '1', type: 'welcome' }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiGet).toHaveBeenCalledWith('/admin/email-templates', {
      params: { page: 2, filter: { search: 'wel', is_active: '1', type: 'welcome' } },
    });
    expect(result.current.data.templates[0].status).toBe('active');
    await act(async () => { await result.current.refetch(); });
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('detail fetch hits the template endpoint and maps the payload', async () => {
    apiGet.mockResolvedValue({ data: { data: { id: 7, type: 'receipt', mjmlBody: '<mjml/>' } } });
    const detail = await fetchEmailTemplateDetail(7);
    expect(apiGet).toHaveBeenCalledWith('/admin/email-templates/7');
    expect(detail.content).toBe('<mjml/>');
  });
});
