import { useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';

// Backend contract (Features\EmailNotifications\Routes\api.php):
//   GET    /admin/email-templates?page&filter[search]&filter[type]&filter[is_active]
//          -> { success, data: [EmailTemplateResource], meta: {total, per_page, current_page, last_page} }
//   POST   /admin/email-templates            {name, type, subject, html_body?, mjml_body?, variables?}
//   PATCH  /admin/email-templates/{id}       same fields, all optional
//   DELETE /admin/email-templates/{id}
//   POST   /admin/email-templates/send-test  {template_id, recipient_email}
// Resource fields are camelCase (htmlBody/mjmlBody/isActive); the editor
// predates them, so map at the API boundary.
export const toEditorTemplate = (template) => {
  if (!template) return template;
  const isActive = template.isActive ?? template.is_active ?? null;
  return {
    ...template,
    key: template.key ?? template.type ?? '',
    type: template.type ?? template.key ?? '',
    isActive,
    is_active: isActive,
    status: template.status ?? (isActive ? 'active' : 'draft'),
    content: template.content ?? template.mjmlBody ?? template.mjml_body ?? template.htmlBody ?? template.html_body ?? '',
  };
};

/** Body field the backend compiles/stores: MJML source wins over raw HTML. */
export const templateBodyPayload = (content = '') => (
  /<\s*mj(ml|-)/i.test(content) ? { mjml_body: content } : { html_body: content }
);

const fetchEmailTemplates = async ({ page = 1, search = '', isActive = '', type = '' } = {}) => {
  const filter = {};
  if (search?.trim()) filter.search = search.trim();
  if (isActive !== '' && isActive != null) filter.is_active = String(isActive);
  if (type) filter.type = type;
  const params = { page };
  if (Object.keys(filter).length) params.filter = filter;
  const response = await api.get('/admin/email-templates', { params });
  const body = response.data ?? {};
  const rows = Array.isArray(body) ? body : body.data ?? [];
  return {
    templates: (Array.isArray(rows) ? rows : []).map(toEditorTemplate),
    meta: body.meta ?? { total: rows.length, per_page: rows.length, current_page: page, last_page: 1 },
  };
};

export const useEmailTemplates = ({ page = 1, search = '', isActive = '', type = '' } = {}) => useQuery({
  queryKey: ['email-templates', { page, search, isActive, type }],
  queryFn: () => fetchEmailTemplates({ page, search, isActive, type }),
  placeholderData: (previous) => previous,
});

/** PRD 207: full detail for the editor (list rows may be stale/truncated). */
export const fetchEmailTemplateDetail = async (id) => {
  const response = await api.get(`/admin/email-templates/${encodeURIComponent(id)}`);
  return toEditorTemplate(response.data?.data || response.data);
};
