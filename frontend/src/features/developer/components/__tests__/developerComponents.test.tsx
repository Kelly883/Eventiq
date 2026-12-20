import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const testWebhook = vi.fn();
const showToast = vi.fn();
vi.mock('../../services/developerService', () => ({ testWebhook: (...a: unknown[]) => testWebhook(...a) }));
vi.mock('../../../../lib/api', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import TabContainer from '../TabContainer';
import DataTable from '../DataTable';
import KeyModal from '../KeyModal';
import WebhookForm from '../WebhookForm';
import ApiKeyForm from '../ApiKeyForm';
import TestWebhookButton from '../TestWebhookButton';
import CopyButton from '../CopyButton';
import EmptyState from '../EmptyState';
import LoadingSkeletons from '../LoadingSkeletons';

describe('step 187 developer portal components', () => {
  beforeEach(() => { testWebhook.mockReset(); showToast.mockReset(); });

  it('TabContainer switches, mobile select, arrow keys', () => {
    const onChange = vi.fn();
    render(<TabContainer tabs={[{ id: 'a', label: 'API Keys' }, { id: 'b', label: 'Webhooks' }]} activeTab="a" onChange={onChange}>{(id: string) => <p>panel {id}</p>}</TabContainer>);
    fireEvent.click(screen.getByRole('tab', { name: 'Webhooks' }));
    expect(onChange).toHaveBeenCalledWith('b');
    fireEvent.change(screen.getByLabelText('Choose section'), { target: { value: 'b' } });
    expect(onChange).toHaveBeenCalledWith('b');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'API Keys' }), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Webhooks' }));
  });

  it('DataTable rows/actions, loading, empty, pagination', () => {
    const onPage = vi.fn(); const act = vi.fn();
    const cols = [{ key: 'name', label: 'Name' }];
    const { rerender } = render(<DataTable columns={cols} data={[{ id: 1, name: 'Key 1' }]} actions={[{ label: 'Revoke', onClick: act }]} pagination={{ page: 1, totalPages: 2, onPageChange: onPage }} />);
    expect(screen.getByText('Key 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' })); expect(act).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' })); expect(onPage).toHaveBeenCalledWith(2);
    rerender(<DataTable columns={cols} data={[]} loading />);
    expect(screen.getAllByTestId('skeleton-row').length).toBeGreaterThan(2);
    rerender(<DataTable columns={cols} data={[]} emptyTitle="No API Keys Yet" emptyActionLabel="Create" onEmptyAction={act} />);
    expect(screen.getByText('No API Keys Yet')).toBeInTheDocument();
  });

  it('KeyModal shows warning, raw key, copy + done', async () => {
    const onClose = vi.fn();
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(<KeyModal rawKey="sk_live_example" onClose={onClose} />);
    expect(screen.getByText(/only time you'll see this key/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy to Clipboard' }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('sk_live_example'));
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' })); expect(onClose).toHaveBeenCalled();
  });

  it('WebhookForm validates URL + events, submits payload', () => {
    const onSubmit = vi.fn();
    render(<WebhookForm events={['order.created', 'ticket.checked_in']} onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'not-a-url' } });
    fireEvent.click(screen.getByLabelText(/order\.created/));
    fireEvent.click(screen.getByRole('button', { name: 'Create Webhook' }));
    expect(screen.getByText(/valid http/)).toBeInTheDocument();
    expect(screen.getByText(/at least one event/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Endpoint URL'), { target: { value: 'https://example.com/hook' } });
    fireEvent.click(screen.getByLabelText(/ticket\.checked_in/));
    fireEvent.click(screen.getByRole('button', { name: 'Create Webhook' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example.com/hook', subscribedEvents: ['ticket.checked_in'] }));
  });

  it('ApiKeyForm validates name/scope, sends expires_at', () => {
    const onSubmit = vi.fn();
    render(<ApiKeyForm scopes={[{ name: 'events:read', description: 'Read' }]} reservedScopes={['tickets:write']} onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create Key' }));
    expect(screen.getByText(/Give this key a name/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Prod' } });
    fireEvent.change(screen.getByLabelText(/Expires/), { target: { value: '2999-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Key' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: 'Prod', scopes: ['events:read'], expires_at: expect.stringContaining('2999-01-01') }));
    expect(screen.getByLabelText(/tickets:write \(coming soon\)/)).toBeDisabled();
  });

  it('TestWebhookButton reports real success and failure', async () => {
    testWebhook.mockResolvedValue({ data: { success: true, status_code: 200 } });
    render(<TestWebhookButton webhookId={7} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Test sent successfully', expect.stringContaining('200'), 'success'));
    testWebhook.mockResolvedValue({ data: { success: false, status_code: 500, error: 'boom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Test delivery failed', 'boom', 'error'));
  });

  it('CopyButton, EmptyState, LoadingSkeletons render', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(<><CopyButton text="abc" /><EmptyState title="No API Keys Yet" description="Create one" actionLabel="Create" onAction={vi.fn()} /><LoadingSkeletons rows={3} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
    expect(screen.getByText('No API Keys Yet')).toBeInTheDocument();
    expect(screen.getAllByTestId('skeleton-row')).toHaveLength(3);
  });
});
