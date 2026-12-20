import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPut = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    put: (...args: unknown[]) => apiPut(...args),
    delete: vi.fn(),
  },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS twin is what vite resolves at runtime
import { roleService } from '../services/roleService.js';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

describe('step 325 role/permission testing gaps', () => {
  beforeEach(() => { apiGet.mockReset(); apiPost.mockReset(); apiPut.mockReset(); });

  it('error handler maps every role-page status to friendly copy', () => {
    const err = (status: number) => ({ response: { status, data: { message: 'raw' } } });
    expect(friendlyErrorMessage(err(401))).toMatch(/Session expired/);
    expect(friendlyErrorMessage(err(403))).toMatch(/Access Denied/);
    expect(friendlyErrorMessage(err(404))).toMatch(/could not find/i);
    expect(friendlyErrorMessage(err(429))).toMatch(/Too many requests/);
    expect(friendlyErrorMessage(err(500))).not.toMatch(/raw/);
  });

  it('assignRole rejects empty userIds and missing roleId without calling the API', async () => {
    await expect(roleService.assignRole({ userIds: [], roleId: 2 }))
      .rejects.toThrow(/at least one user/);
    await expect(roleService.assignRole({ userIds: ['7'], roleId: '' }))
      .rejects.toThrow(/Select a role/);
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('assignRole posts userIds/roleId/reason and surfaces maker-checker 202', async () => {
    apiPost.mockResolvedValue({ status: 202, data: { requires_second_approval: true, requests: [{ id: 1 }] } });
    const result = await roleService.assignRole({ userIds: ['7', '8'], roleId: 3, reason: 'ops' });
    expect(apiPost).toHaveBeenCalledWith('/admin/roles/assign', { userIds: ['7', '8'], roleId: 3, reason: 'ops' });
    expect(result.requiresSecondApproval).toBe(true);
    expect(result.requests).toHaveLength(1);
  });

  it('updateRolePermissions validates permission ids before calling the API', async () => {
    await expect(roleService.updateRolePermissions(2, [0])).rejects.toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
    apiPut.mockResolvedValue({ data: { ok: true } });
    await roleService.updateRolePermissions(2, [4, 5]);
    expect(apiPut).toHaveBeenCalledWith('/admin/roles/2/permissions', { permissions: [4, 5] });
  });
});
