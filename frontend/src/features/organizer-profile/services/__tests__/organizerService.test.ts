import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: {
    get: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
  },
}));

import { api } from '../../../../lib/api';
import { organizerService, organizerApiError } from '../organizerService';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
};

describe('organizerService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads own profile from the bearer endpoint', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: { id: 7, displayName: 'Acme' } } });
    await expect(organizerService.getProfile()).resolves.toEqual({ id: 7, displayName: 'Acme' });
    expect(mockedApi.get).toHaveBeenCalledWith('/organizers/me');
  });

  it('saves profile via PATCH /organizers/me/update (not the Sanctum-only legacy route)', async () => {
    mockedApi.patch.mockResolvedValue({ data: { data: { displayName: 'New' } } });
    await organizerService.updateProfile({ displayName: 'New' });
    expect(mockedApi.patch).toHaveBeenCalledWith('/organizers/me/update', { displayName: 'New' });
  });

  it('loads and saves profile settings via the settings endpoint', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: { isPublic: true } } });
    await expect(organizerService.getProfileSettings()).resolves.toEqual({ isPublic: true });
    expect(mockedApi.get).toHaveBeenCalledWith('/organizers/me/profile-settings');

    mockedApi.put.mockResolvedValue({ data: { data: { isPublic: false } } });
    await expect(
      organizerService.updateProfileSettings({ isPublic: false }),
    ).resolves.toEqual({ isPublic: false });
    expect(mockedApi.put).toHaveBeenCalledWith('/organizers/me/profile-settings', { isPublic: false });
  });

  it('surfaces Laravel validation errors as a readable message', () => {
    const err = {
      response: {
        status: 422,
        data: {
          message: 'The given data was invalid.',
          errors: { website: ['The website must be a valid URL.'] },
        },
      },
    };
    expect(organizerApiError(err, 'fallback')).toBe('The website must be a valid URL.');
    expect(organizerApiError(new Error('boom'), 'fallback')).toBe('fallback');
  });
});
