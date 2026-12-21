import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const getMetrics = vi.hoisted(() => vi.fn());
const getAlerts = vi.hoisted(() => vi.fn());
const getActivityFeed = vi.hoisted(() => vi.fn());
vi.mock('../services/apiClient', () => ({
  adminApi: {
    getMetrics: (...a: unknown[]) => getMetrics(...a),
    getAlerts: (...a: unknown[]) => getAlerts(...a),
    getActivityFeed: (...a: unknown[]) => getActivityFeed(...a),
  },
}));
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn() }, showToast: vi.fn() }));

import { adminErrorMessage } from '../utils/adminErrors';
// @ts-ignore JS module
import AdminDashboardPage from '../pages/AdminDashboardPage';

const err = (status: number, message = 'raw', errors?: Record<string, string[]>) =>
  ({ response: { status, data: { message, errors } } });

describe('PRD 320 admin error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mapping: 401/403/400-field/500/network plain', () => {
    expect(adminErrorMessage(err(401, 'raw'), 'x')).toMatch(/Session expired\. Please log in again\./);
    expect(adminErrorMessage(err(403, 'raw'), 'x')).toMatch(/Access Denied — only admins can view this page/);
    expect(adminErrorMessage(err(400, 'bad', { reason: ['Suspend reason is required'] }), 'x'))
      .toMatch(/Suspend reason is required/);
    expect(adminErrorMessage(err(500, 'SQLSTATE'), 'x')).toMatch(/Something went wrong\. Please try again\./);
    expect(adminErrorMessage(err(500, 'SQLSTATE'), 'x')).not.toMatch(/SQLSTATE/);
    expect(adminErrorMessage(new Error('Network Error'), 'x'))
      .toMatch(/Network error\. Check your connection and try again\./);
  });

  it('dashboard overview failure: skeleton + error banner + Retry, no stale data', async () => {
    getMetrics.mockRejectedValue(err(500, 'SQLSTATE boom'));
    getAlerts.mockRejectedValue(err(500, 'SQLSTATE boom'));
    getActivityFeed.mockRejectedValue(err(500, 'SQLSTATE boom'));
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    expect(await screen.findByText(/Something went wrong\. Please try again\./)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Loading dashboard/i)).toBeInTheDocument();
  });
});

import { fireEvent } from '@testing-library/react';
import { adminErrorStatus, isAdminAccessDenied, reportAdminError } from '../utils/adminErrors';
// @ts-ignore JS module
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';

describe('PRD 320 per-page 403 + monitoring', () => {
  it('status helpers identify 403 only', () => {
    expect(adminErrorStatus(err(403))).toBe(403);
    expect(isAdminAccessDenied(err(403))).toBe(true);
    expect(isAdminAccessDenied(err(500))).toBe(false);
    expect(adminErrorStatus(new Error('Network Error'))).toBeNull();
  });

  it('reportAdminError is a no-op without a DSN (never claims logged)', () => {
    expect(reportAdminError(err(500, 'SQLSTATE'), 'dashboard')).toBe(false);
    expect(reportAdminError(err(403), 'dashboard')).toBe(false);
  });

  it('dashboard 403 shows full-page Access Denied with back button, no skeleton', async () => {
    getMetrics.mockRejectedValue(err(403, 'Forbidden raw'));
    getAlerts.mockRejectedValue(err(403, 'Forbidden raw'));
    getActivityFeed.mockRejectedValue(err(403, 'Forbidden raw'));
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Access Denied' })).toBeInTheDocument();
    expect(screen.getByText(/only admins can view this page/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go back' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Loading dashboard/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Forbidden raw/)).not.toBeInTheDocument();
  });

  it('AdminAccessDenied names the page and links to dashboard', () => {
    render(<MemoryRouter><AdminAccessDenied pageName="user management" /></MemoryRouter>);
    expect(screen.getByText(/permission to view user management/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my dashboard' })).toHaveAttribute('href', '/dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
  });
});
