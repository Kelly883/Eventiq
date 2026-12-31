import React from 'react';
import TemplateStatusBadge from './TemplateStatusBadge';

export const EMAIL_TEMPLATE_TYPES = [
  'order_confirmation', 'event_reminder', 'welcome_email',
  'ticket_confirmation', 'password_reset', 'refund_update',
];
const typeLabel = (t) => String(t || 'Template').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * PRD 179 template list. Rows are server-filtered/paginated
 * (filter[search|type|is_active] via useEmailTemplates); filters here
 * only report changes upward so counts match the backend.
 */
const TemplateList = ({
  templates, selectedTemplate, onSelect, searchQuery, onSearchChange,
  typeFilter = '', onTypeFilterChange, statusFilter = '', onStatusFilterChange,
  loading = false, error = null, onRetry, onCreate,
}) => {
  const rows = templates ?? [];
  const types = [...new Set([...EMAIL_TEMPLATE_TYPES, ...rows.map((t) => t.type || t.key).filter(Boolean)])];
  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
      <div className="p-4 border-b border-slate-100">
        <h2 className="font-semibold text-slate-800">Templates</h2>
        <p className="text-xs text-slate-500 mt-0.5">{rows.length} templates on this page</p>
      </div>
      <div className="space-y-2 p-3 border-b border-slate-100">
        <label className="sr-only" htmlFor="template-search">Search templates</label>
        <input id="template-search" type="text" value={searchQuery}
          onChange={(e) => onSearchChange?.(e.target.value)} placeholder="Search templates..."
          className="min-h-[44px] w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <div className="flex gap-2">
          <label className="sr-only" htmlFor="template-type-filter">Filter by type</label>
          <select id="template-type-filter" value={typeFilter} onChange={(e) => onTypeFilterChange?.(e.target.value)}
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-200 px-2 text-sm">
            <option value="">All types</option>
            {types.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
          </select>
          <label className="sr-only" htmlFor="template-status-filter">Filter by status</label>
          <select id="template-status-filter" value={statusFilter} onChange={(e) => onStatusFilterChange?.(e.target.value)}
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-200 px-2 text-sm">
            <option value="">All statuses</option>
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </select>
        </div>
      </div>
      <div className="divide-y divide-slate-100 max-h-[500px] overflow-y-auto" aria-busy={loading}>
        {loading ? (
          <div className="space-y-3 p-4">{[1, 2, 3].map((i) => <div key={i} role="status" aria-label="Loading templates" className="h-16 animate-pulse rounded-lg bg-slate-100" />)}</div>
        ) : error ? (
          <div role="alert" className="p-4 text-sm text-red-700"><p>{error}</p>
            {onRetry && <button type="button" onClick={onRetry} className="min-h-[44px] inline-flex items-center justify-center mt-2 font-semibold underline">Retry</button>}</div>
        ) : rows.length > 0 ? rows.map((template) => (
          <button key={template.id} type="button" onClick={() => onSelect(template)}
            aria-current={selectedTemplate?.id === template.id || undefined}
            className={`w-full text-left p-4 hover:bg-slate-50 transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500 ${selectedTemplate?.id === template.id ? 'bg-indigo-50 border-l-4 border-indigo-600' : ''}`}>
            <div className="break-words font-medium text-slate-800">{template.name}</div>
            <div className="text-xs text-slate-500 mt-0.5 truncate">{template.subject}</div>
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-800">{typeLabel(template.type || template.key)}</span>
              <TemplateStatusBadge isActive={template.isActive} />
              {template.createdAt && <span className="text-[10px] text-slate-400 ml-auto">{new Date(template.createdAt).toLocaleDateString()}</span>}
            </div>
          </button>
        )) : (
          <div className="p-4 text-center text-slate-500 text-sm">
            <p>{searchQuery || typeFilter || statusFilter ? 'No templates match your filters.' : 'No templates'}</p>
            {onCreate && <button type="button" onClick={onCreate} className="mt-3 min-h-[44px] rounded-lg bg-emerald-600 px-4 font-medium text-white hover:bg-emerald-700">Create Template</button>}
          </div>
        )}
      </div>
    </div>
  );
};
export default TemplateList;
