import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'a1', role: 'admin', roles: [{ name: 'admin' }] }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../../lib/api';
// @ts-ignore JSX page
import AdminSettingsPage from '../AdminSettingsPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const settings = [
  { id: 's1', settingKey: 'fraud.auto_block_threshold', settingValue: 70, valueType: 'number', description: 'Risk score at/above which transactions auto-block', category: 'fraud', isEditable: true },
  { id: 's2', settingKey: 'notifications.email_enabled', settingValue: true, valueType: 'boolean', description: 'Master switch for transactional email', category: 'notifications', isEditable: true },
  { id: 's3', settingKey: 'payments.default_currency', settingValue: 'NGN', valueType: 'string', description: 'Default settlement/display currency', category: 'payments', isEditable: true },
  { id: 's4', settingKey: 'system.custom_thing_enabled', settingValue: false, valueType: 'boolean', description: '', category: 'system', isEditable: true },
];

const renderPage = () => {
  mockedApi.get.mockResolvedValue({ data: { data: settings, currentPage: 1, lastPage: 1, perPage: 20, total: 4 } });
  return render(
    <MemoryRouter initialEntries={['/admin/settings']}>
      <Routes><Route path="/admin/settings/*" element={<AdminSettingsPage />} /></Routes>
    </MemoryRouter>,
  );
};

describe('admin Platform settings humanized UI', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows friendly labels with raw key as small secondary text, grouped by category', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Auto-block threshold' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Email notifications' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Default currency' })).toBeInTheDocument();
    // fallback humanization for unknown keys
    expect(screen.getByRole('heading', { name: 'Custom thing enabled' })).toBeInTheDocument();
    // raw key still visible, secondary
    expect(screen.getByText('fraud.auto_block_threshold')).toBeInTheDocument();
    // category sections, not "fraud · number" jargon
    expect(screen.getByRole('heading', { name: 'Fraud protection' })).toBeInTheDocument();
    expect(screen.queryByText(/fraud · number/)).not.toBeInTheDocument();
    expect(screen.queryByText(/notifications · boolean/)).not.toBeInTheDocument();
  });

  it('boolean is an On/Off switch (44px), not a true/false dropdown', async () => {
    renderPage();
    const sw = await screen.findByRole('switch', { name: /email notifications/i });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    expect(sw.className).toMatch(/min-h-\[44px\]/);
    expect(screen.getByText('On')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'true' })).not.toBeInTheDocument();
    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(screen.getAllByText('Off').length).toBeGreaterThan(0);
  });

  it('Save is disabled until dirty, then highlighted with Unsaved indicator; payload key unchanged', async () => {
    mockedApi.put.mockResolvedValue({ data: { data: { ...settings[0], settingValue: 80 } } });
    renderPage();
    const input = await screen.findByLabelText(/auto-block threshold/i);
    expect(input.className).toMatch(/text-base/);
    const saves = screen.getAllByRole('button', { name: 'Save' });
    expect(saves[0]).toBeDisabled();
    expect(screen.queryByText(/unsaved changes/i)).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: '80' } });
    expect(saves[0]).toBeEnabled();
    expect(saves[0].className).toMatch(/bg-indigo-600/);
    expect(screen.getByText(/unsaved changes/i)).toBeInTheDocument();
    fireEvent.click(saves[0]);
    fireEvent.click(await screen.findByRole('button', { name: /save setting/i }));
    await waitFor(() => expect(mockedApi.put).toHaveBeenCalled());
    expect(JSON.stringify(mockedApi.put.mock.calls)).toContain('fraud.auto_block_threshold');
    expect(JSON.stringify(mockedApi.put.mock.calls)).toContain('80');
  });
});
