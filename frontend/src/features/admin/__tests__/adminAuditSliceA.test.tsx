import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const apiPost = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: vi.fn(async () => ({ data: [] })),
    post: (...args: unknown[]) => apiPost(...args),
    put: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({ data: {} })),
  },
}));

import { roleService } from '../../roles/services/roleService';
// @ts-expect-error untyped JSX component
import { ConfirmDialog } from '../components/common/ConfirmDialog';
// @ts-expect-error untyped JSX component
import BulkActionBar from '../../compliance/components/BulkActionBar';

describe('admin audit slice A regressions', () => {
  beforeEach(() => { apiPost.mockReset(); apiPost.mockResolvedValue({ data: { updated: 1 } }); });

  it('assignRole forwards confirmHighRisk (server requires it for high-risk roles)', async () => {
    await roleService.assignRole({ userIds: ['7'], roleId: 3, reason: 'cover', confirmHighRisk: true });
    expect(apiPost).toHaveBeenCalledWith('/admin/roles/assign', expect.objectContaining({
      userIds: ['7'], roleId: 3, reason: 'cover', confirmHighRisk: true,
    }));
  });

  it('ConfirmDialog fires onConfirm once on rapid double-click before busy re-renders', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open title="Delete?" message="Sure?" confirmLabel="Delete"
      onCancel={() => {}} onConfirm={onConfirm} />);
    const btn = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(btn.className).toContain('min-h-[44px]');
  });

  it('bulk tag cannot double-submit while a tag request is in flight', async () => {
    let resolveTag: () => void = () => {};
    const onTag = vi.fn(() => new Promise<void>((r) => { resolveTag = r; }));
    render(<BulkActionBar selectedCount={2} onTag={onTag} onClearSelection={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tag for Review' }));
    fireEvent.change(document.getElementById('bulk-tag-name')!, { target: { value: 'reviewed' } });
    const submit = screen.getByRole('button', { name: 'Tag logs' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(onTag).toHaveBeenCalledTimes(1);
    resolveTag();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
