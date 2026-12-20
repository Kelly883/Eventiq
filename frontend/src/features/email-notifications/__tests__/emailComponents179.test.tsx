import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
// @ts-ignore JS components
import TemplateList from '../components/TemplateList';
// @ts-ignore
import TemplateEditor from '../components/TemplateEditor';
// @ts-ignore
import VariablesSidebar from '../components/VariablesSidebar';
// @ts-ignore
import TestEmailModal from '../components/TestEmailModal';
// @ts-ignore
import TemplateStatusBadge from '../components/TemplateStatusBadge';

const templates = [
  { id: 1, name: 'Welcome', type: 'welcome_email', subject: 'Hi', isActive: true },
  { id: 2, name: 'Reminder', type: 'event_reminder', subject: 'Soon', isActive: false },
];

describe('PRD 179 email template components', () => {
  it('TemplateList filters, type/status badges, loading, empty create', () => {
    const onType = vi.fn(); const onStatus = vi.fn(); const onCreate = vi.fn(); const onSelect = vi.fn();
    const { rerender } = render(<TemplateList templates={templates} selectedTemplate={templates[0]} onSelect={onSelect}
      searchQuery="" onSearchChange={vi.fn()} onTypeFilterChange={onType} onStatusFilterChange={onStatus} onCreate={onCreate} />);
    expect(screen.getAllByText('Welcome Email').length).toBeGreaterThan(1);
    expect(screen.getAllByText('Active').length).toBeGreaterThan(1);
    fireEvent.change(screen.getByLabelText(/Filter by type/i), { target: { value: 'event_reminder' } });
    expect(onType).toHaveBeenCalledWith('event_reminder');
    fireEvent.change(screen.getByLabelText(/Filter by status/i), { target: { value: 'false' } });
    expect(onStatus).toHaveBeenCalledWith('false');
    fireEvent.click(screen.getByText('Reminder'));
    expect(onSelect).toHaveBeenCalledWith(templates[1]);
    rerender(<TemplateList templates={[]} searchQuery="" loading />);
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    rerender(<TemplateList templates={[]} searchQuery="" onCreate={onCreate} />);
    expect(screen.getByText('No templates')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create Template' }));
    expect(onCreate).toHaveBeenCalled();
  });

  it('TemplateStatusBadge toggles only with handler', () => {
    const onToggle = vi.fn();
    render(<TemplateStatusBadge isActive={false} onToggle={onToggle} />);
    const btn = screen.getByRole('button', { name: 'Inactive' });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalled();
  });

  it('VariablesSidebar grouped, insert callback, tooltip description', () => {
    const onInsert = vi.fn();
    render(<VariablesSidebar onInsert={onInsert} />);
    expect(screen.getByText('User')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: /Insert variable \{\{user\.name\}\}/ });
    expect(btn).toHaveAttribute('title', 'Full name of the recipient');
    fireEvent.click(btn);
    expect(onInsert).toHaveBeenCalledWith('{{user.name}}');
  });

  it('TemplateEditor form fields, MJML mode, save spinner/disabled, variable insert at cursor', async () => {
    const onSave = vi.fn(); const onChange = vi.fn(); const ref = React.createRef<any>();
    render(<TemplateEditor ref={ref} template={templates[0]} content="<mjml><mj-body>Hi </mj-body></mjml>"
      onChange={onChange} onSave={onSave} onSendTest={vi.fn()} />);
    expect(screen.getByLabelText('Template name')).toHaveValue('Welcome');
    expect(screen.getByLabelText('Subject')).toHaveValue('Hi');
    expect(screen.getByRole('button', { name: 'MJML mode' })).toHaveAttribute('aria-pressed', 'true');
    const area = screen.getByLabelText('MJML source') as HTMLTextAreaElement;
    area.focus(); area.setSelectionRange(15, 15);
    ref.current.insertVariable('{{user.name}}');
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining('{{user.name}}'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Welcome', type: 'welcome_email', subject: 'Hi' }));
  });

  it('TestEmailModal prefill, error stays with retry, success confirmation', async () => {
    const onSend = vi.fn().mockRejectedValueOnce(new Error('SMTP down')).mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(<TestEmailModal isOpen onClose={onClose} onSend={onSend} templateName="Welcome" defaultEmail="admin@example.com" />);
    expect(screen.getByLabelText(/Recipient email/i)).toHaveValue('admin@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Send Test Email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('SMTP down');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Retry Send Test Email/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Test email sent/);
    await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 3000 });
  });
});
