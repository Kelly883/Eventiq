import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
}));

import { api } from '../../../../lib/api';
import { fraudApi } from '../fraudApi';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
};

describe('fraudApi (canonical /api/admin/fraud contract)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists alerts via /admin/fraud/alerts with cleaned params (baseURL adds /api)', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: [{ id: 1, status: 'pending' }],
        meta: { current_page: 2, last_page: 4, per_page: 15, total: 50 },
      },
    });
    const result = await fraudApi.listAlerts({
      search: '  amina ',
      status: 'pending',
      risk_level: 'critical',
      page: 2,
      per_page: 15,
    });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/fraud/alerts', {
      params: { search: 'amina', status: 'pending', risk_level: 'critical', page: 2, per_page: 15 },
    });
    expect(result.data).toHaveLength(1);
    expect(result.meta).toEqual({ current_page: 2, last_page: 4, per_page: 15, total: 50 });
  });

  it('omits empty filters instead of sending blanks', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [], meta: { current_page: 1, last_page: 1, per_page: 15, total: 0 } } });
    await fraudApi.listAlerts({ search: '   ', page: 1, per_page: 15 });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/fraud/alerts', {
      params: { page: 1, per_page: 15 },
    });
  });

  it('gets one alert and unwraps { data }', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: { id: 7, status: 'escalated' } } });
    await expect(fraudApi.getAlert(7)).resolves.toEqual({ id: 7, status: 'escalated' });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/fraud/alerts/7');
  });

  it('gets stats from /admin/fraud/stats and unwraps { data }', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: { total_checks: 10, pending: 2 } } });
    await expect(fraudApi.getStats()).resolves.toEqual({ total_checks: 10, pending: 2 });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/fraud/stats');
  });

  it('reviews via PATCH .../review with action and trimmed note', async () => {
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 7, status: 'approved' } } });
    await expect(fraudApi.reviewAlert(7, 'approve', '  verified buyer ')).resolves.toEqual({
      id: 7,
      status: 'approved',
    });
    expect(mockedApi.patch).toHaveBeenCalledWith('/admin/fraud/alerts/7/review', {
      action: 'approve',
      note: 'verified buyer',
    });
  });

  it('omits a blank note from the review payload', async () => {
    mockedApi.patch.mockResolvedValue({ data: { data: { id: 7, status: 'dismissed' } } });
    await fraudApi.reviewAlert(7, 'dismiss', '   ');
    expect(mockedApi.patch).toHaveBeenCalledWith('/admin/fraud/alerts/7/review', {
      action: 'dismiss',
    });
  });
});
