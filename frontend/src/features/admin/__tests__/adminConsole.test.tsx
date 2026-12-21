import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../lib/api';
import { normalizePagination, pageWindow } from '../utils/pagination';
import { buildCsv, escapeCsvCell } from '../utils/csv';
import { validateSetting, validateFraudThresholdPair } from '../utils/settingValidation';
import { exportAdminList } from '../utils/exportList';
// @ts-ignore JSX components
import { NavigationTiles } from '../components/dashboard/NavigationTiles';
// @ts-ignore
import { PaginationControls } from '../components/common/PaginationControls';
// @ts-ignore
import { ConfirmDialog } from '../components/common/ConfirmDialog';
// @ts-ignore
import { ActivityFeed } from '../components/dashboard/ActivityFeed';
// @ts-ignore
import { QuickStatsSection } from '../components/dashboard/QuickStatsSection';
import { useAdminDashboard } from '../hooks/useAdminDashboard';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

describe('normalizePagination', () => {
  it('handles camelCase admin envelope', () => {
    expect(normalizePagination({ currentPage: 2, lastPage: 5, perPage: 20, total: 95 }))
      .toEqual({ currentPage: 2, lastPage: 5, perPage: 20, total: 95 });
  });
  it('handles Laravel meta envelope', () => {
    expect(normalizePagination({ meta: { current_page: 3, last_page: 4, per_page: 10, total: 35 } }))
      .toEqual({ currentPage: 3, lastPage: 4, perPage: 10, total: 35 });
  });
  it('handles compliance meta and role-request shapes, deriving lastPage', () => {
    expect(normalizePagination({ meta: { total: 41, page: 2, perPage: 20 } }).lastPage).toBe(3);
    expect(normalizePagination({ requests: [], total: 0, page: 1, limit: 20 }))
      .toEqual({ currentPage: 1, lastPage: 1, perPage: 20, total: 0 });
  });
  it('pageWindow compresses long ranges', () => {
    expect(pageWindow(10, 20)).toEqual([1, '…', 8, 9, 10, 11, 12, '…', 20]);
  });
});

describe('CSV export safety', () => {
  it('neutralizes spreadsheet formula injection and quotes cells', () => {
    expect(escapeCsvCell('=2+5')).toBe("'=2+5");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('a,"b"')).toBe('"a,""b"""');
    const csv = buildCsv([{ key: 'name', label: 'name' }], [{ name: '=cmd' }]);
    expect(csv).toContain("'=cmd");
  });

  it('falls back to paging the list endpoint when server export is missing', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 404 } });
    const createObjectURL = vi.fn(() => 'blob:x');
    const revokeObjectURL = vi.fn();
    Object.assign(window.URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const listFn = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: 1 }], currentPage: 1, lastPage: 2, perPage: 100, total: 2 })
      .mockResolvedValueOnce({ data: [{ id: 2 }], currentPage: 2, lastPage: 2, perPage: 100, total: 2 });
    const result = await exportAdminList({
      resource: 'users',
      filters: { status: 'active' },
      listFn,
      columns: [{ key: 'id', label: 'id' }],
      filename: 'users.csv',
    });
    expect(result).toEqual({ source: 'client', rows: 2, truncated: false });
    expect(listFn).toHaveBeenCalledTimes(2);
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });
});

describe('setting semantic validation', () => {
  const commission = { settingKey: 'payments.platform_commission_percentage', valueType: 'number' };
  it('rejects commission outside 0-100 (the -1000 case)', () => {
    expect(validateSetting(commission, '-1000').error).toMatch(/out of range/i);
    expect(validateSetting(commission, '101').error).toMatch(/out of range/i);
    expect(validateSetting(commission, '10').value).toBe(10);
  });
  it('validates thresholds, currency, email and retention days', () => {
    expect(validateSetting({ settingKey: 'fraud.auto_block_threshold', valueType: 'number' }, '9000').error).toBeTruthy();
    expect(validateSetting({ settingKey: 'payments.default_currency', valueType: 'string' }, 'ngn').value).toBe('NGN');
    expect(validateSetting({ settingKey: 'payments.default_currency', valueType: 'string' }, 'NAIRA').error).toBeTruthy();
    expect(validateSetting({ settingKey: 'platform.support_email', valueType: 'string' }, 'not-an-email').error).toBeTruthy();
    expect(validateSetting({ settingKey: 'system.audit_retention_days', valueType: 'number' }, '0').error).toBeTruthy();
    expect(validateSetting({ settingKey: 'system.audit_retention_days', valueType: 'number' }, '1.5').error).toBeTruthy();
  });
  it('review threshold must stay below auto-block threshold', () => {
    const all = [
      { settingKey: 'fraud.review_threshold', valueType: 'number', settingValue: 70 },
      { settingKey: 'fraud.auto_block_threshold', valueType: 'number', settingValue: 90 },
    ];
    expect(validateFraudThresholdPair(all[0], 95, all)).toMatch(/below the auto-block/i);
    expect(validateFraudThresholdPair(all[1], 60, all)).toMatch(/above the review/i);
    expect(validateFraudThresholdPair(all[0], 80, all)).toBeUndefined();
  });
});

describe('NavigationTiles', () => {
  it('links to real admin routes, never #', () => {
    render(<MemoryRouter><NavigationTiles /></MemoryRouter>);
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(3);
    for (const link of links) {
      expect(link.getAttribute('href')).toMatch(/^\/admin/);
    }
    expect(screen.getByRole('link', { name: /pending approvals/i })).toHaveAttribute('href', '/admin/approvals');
  });
});

describe('PaginationControls', () => {
  it('reaches page 2 and reports the visible range', () => {
    const onPageChange = vi.fn();
    render(
      <PaginationControls page={1} lastPage={5} perPage={20} total={95} onPageChange={onPageChange} />,
    );
    expect(screen.getByText(/Showing 1–20 of 95/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(screen.getByRole('button', { name: /previous page/i })).toBeDisabled();
  });
});

describe('ConfirmDialog', () => {
  it('requires a reason before confirming destructive actions', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Reject refund?"
        confirmLabel="Reject refund"
        destructive
        requireReason
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    const confirm = screen.getByRole('button', { name: 'Reject refund' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Duplicate request' } });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith('Duplicate request');
  });
});

describe('ActivityFeed focus preservation', () => {
  it('keeps the filter input mounted while loading and when empty', () => {
    const { rerender } = render(
      <ActivityFeed loading data={[]} filter="fraud" onFilterChange={() => {}} onClearFilter={() => {}} />,
    );
    expect(screen.getByLabelText(/filter activities/i)).toHaveValue('fraud');
    rerender(
      <ActivityFeed loading={false} data={[]} filter="fraud" onFilterChange={() => {}} onClearFilter={() => {}} />,
    );
    expect(screen.getByLabelText(/filter activities/i)).toHaveValue('fraud');
    expect(screen.getByText(/no recent admin activity/i)).toBeInTheDocument();
  });
});

describe('QuickStatsSection labels', () => {
  it('labels match API definitions, not generic buckets', () => {
    render(
      <MemoryRouter>
        <QuickStatsSection
          loading={false}
          data={{ period: '30d', activeEvents: 3, pendingApprovals: 2, flaggedTransactions: 1, failedPayouts: 4 }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/draft events \+ pending payouts/i)).toBeInTheDocument();
    expect(screen.getByText(/flagged events & blocking fraud/i)).toBeInTheDocument();
    expect(screen.getByText(/failed payouts \(last 30 days\)/i)).toBeInTheDocument();
  });
});

describe('useAdminDashboard polling', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('keeps previous data during background refresh (no skeleton flash)', async () => {
    vi.useFakeTimers();
    const metrics = {
      period: '30d', totalRevenue: '100.00', revenue_by_currency: [{ currency: 'NGN', gross: '100.00' }],
      activeEvents: 1, pendingApprovals: 0, flaggedTransactions: 0, failedPayouts: 0,
      revenueTrend: 'up', eventsTrend: 'flat', transactionsTrend: 'flat',
    };
    mockedApi.get.mockImplementation((url: string) => {
      if (url.includes('metrics')) return Promise.resolve({ data: { data: metrics } });
      return Promise.resolve({ data: { data: [] } });
    });
    const { result } = renderHook(() => useAdminDashboard());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.loading).toBe(false);
    expect(result.current.metrics?.revenueByCurrency).toEqual([
      { currency: 'NGN', gross: '100.00', refunds: undefined, net: undefined, orders: undefined },
    ]);

    // Next poll hangs: data must stay, loading must stay false.
    mockedApi.get.mockImplementation(() => new Promise(() => {}));
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); }); // step 238: 60s poll
    expect(result.current.loading).toBe(false);
    expect(result.current.isRefetching).toBe(true);
    expect(result.current.metrics?.activeEvents).toBe(1);
  });
});
