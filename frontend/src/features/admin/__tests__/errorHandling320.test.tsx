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
