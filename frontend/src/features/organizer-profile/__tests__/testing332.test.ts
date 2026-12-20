import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
    patch: vi.fn(),
    put: vi.fn(),
  },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS service
import { organizerService } from '../services/organizerService';

describe('step 332 organizer profile testing gaps', () => {
  beforeEach(() => { apiGet.mockReset(); apiPost.mockReset(); });

  it('public events: encoded id, status/limit/offset params, envelope preserved', async () => {
    apiGet.mockResolvedValue({
      data: { events: [{ id: 1 }], total: 41, limit: 20, offset: 20 },
    });
    const result = await organizerService.getPublicEvents('7/../me', 'upcoming', 20, 20);
    expect(apiGet).toHaveBeenCalledWith('/organizers/7%2F..%2Fme/events', {
      params: { status: 'upcoming', limit: 20, offset: 20 },
    });
    expect(result).toEqual({ events: [{ id: 1 }], total: 41, limit: 20, offset: 20 });
  });

  it('public events: missing envelope fields fall back instead of crashing', async () => {
    apiGet.mockResolvedValue({ data: { events: [{ id: 1 }, { id: 2 }] } });
    await expect(organizerService.getPublicEvents(9)).resolves.toEqual({
      events: [{ id: 1 }, { id: 2 }], total: 2, limit: 20, offset: 0,
    });
    apiGet.mockResolvedValue({ data: null });
    await expect(organizerService.getPublicEvents(9)).resolves.toEqual({
      events: [], total: 0, limit: 20, offset: 0,
    });
  });

  it('avatar upload sends multipart FormData and unwraps either avatarUrl shape', async () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    apiPost.mockResolvedValue({ data: { avatarUrl: '/storage/a.png' } });
    await expect(organizerService.uploadAvatar(file)).resolves.toBe('/storage/a.png');

    const [url, body, config] = apiPost.mock.calls[0];
    expect(url).toBe('/organizers/me/upload-avatar');
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('avatar')).toBe(file);
    expect(config).toEqual({ headers: { 'Content-Type': 'multipart/form-data' } });

    apiPost.mockResolvedValue({ data: { data: { avatarUrl: '/storage/b.png' } } });
    await expect(organizerService.uploadAvatar(file)).resolves.toBe('/storage/b.png');
    apiPost.mockResolvedValue({ data: {} });
    await expect(organizerService.uploadAvatar(file)).resolves.toBeNull();
  });

  it('audit log loads the first page and defaults to an empty list', async () => {
    apiGet.mockResolvedValue({ data: { data: [{ id: 1, action: 'profile_updated' }] } });
    await expect(organizerService.getProfileAuditLog())
      .resolves.toEqual([{ id: 1, action: 'profile_updated' }]);
    expect(apiGet).toHaveBeenCalledWith('/organizer/profile/audit-log', {
      params: { per_page: 10 },
    });

    apiGet.mockResolvedValue({ data: null });
    await expect(organizerService.getProfileAuditLog()).resolves.toEqual([]);
  });
});
