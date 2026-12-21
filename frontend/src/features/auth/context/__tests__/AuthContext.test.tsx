import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  refreshCsrf: vi.fn(async () => {}),
  showToast: vi.fn(),
}));
vi.mock('../../../../lib/authRoles', () => ({
  getUserRoles: (user: any) => (user?.roles || []).map((r: any) => String(r.name).toLowerCase()),
  isAdminUser: (user: any) => (user?.roles || []).some((r: any) => r.name === 'admin'),
}));
vi.mock('../../../../lib/userPreferences', () => ({
  clearUserPreferencesCache: vi.fn(),
}));
// Step 241: startup prefs load through the preference stores.
vi.mock('../../../accessibility-localization/store/preferencesStores', () => ({
  useAccessibilityPreferencesStore: { getState: () => ({ loadAccessibilityPreferences: vi.fn(async () => {}) }) },
  useLocalizationPreferencesStore: { getState: () => ({ loadLocalizationPreferences: vi.fn(async () => {}) }) },
}));
vi.mock('../../../offline/services/deviceToken', () => ({
  clearStoredDeviceToken: vi.fn(async () => {}),
}));
vi.mock('../../services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => (hasAuthTokenMock() ? 'stored-token' : null)),
  hasAuthToken: vi.fn(() => false),
  setAuthToken: vi.fn(),
  clearAuthToken: vi.fn(),
  isRememberedSession: vi.fn(() => false),
}));

const hasAuthTokenMock = vi.hoisted(() => {
  let value = false;
  return Object.assign(() => value, { set: (v: boolean) => { value = v; } });
});

import { api } from '../../../../lib/api';
import { hasAuthToken, clearAuthToken } from '../../services/authTokenStorage';
import { AuthProvider, useAuthContext } from '../AuthContext';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
};
const mockedHasToken = hasAuthToken as unknown as ReturnType<typeof vi.fn>;

// User id is a UUID; organizer row id is a bigint. They must never be
// conflated (the old code fetched /organizers/{userUuid}).
const USER = {
  id: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  email: 'organizer@example.com',
  name: 'Amina Yusuf',
  roles: [{ id: 3, name: 'organizer' }],
};

let ctx: any;
const Capture = () => {
  ctx = useAuthContext();
  return <div data-testid="organizer-id">{ctx.organizerId ?? 'none'}</div>;
};

function mockOrganizerMe(id: number) {
  mockedApi.get.mockImplementation(async (url: string) => {
    if (url === '/auth/me') return { data: USER };
    if (url === '/organizers/me') return { data: { data: { id, displayName: 'Amina' } } };
    throw new Error(`unexpected GET ${url}`);
  });
}

describe('AuthContext organizerId + password reset contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    hasAuthTokenMock.set(false);
    mockedHasToken.mockImplementation(() => hasAuthTokenMock());
    ctx = null;
  });

  it('resolves organizerId via GET /organizers/me on login', async () => {
    mockOrganizerMe(42);
    mockedApi.post.mockResolvedValue({
      data: { user: USER, token: 'tok', remember_me: false },
    });
    render(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
    await act(async () => {
      await ctx.login(USER.email, 'password123');
    });
    expect(mockedApi.get).toHaveBeenCalledWith('/organizers/me');
    expect(mockedApi.get).not.toHaveBeenCalledWith(`/organizers/${USER.id}`);
    await waitFor(() => expect(screen.getByTestId('organizer-id')).toHaveTextContent('42'));
  });

  it('resolves organizerId via GET /organizers/me on session restore and refresh', async () => {
    hasAuthTokenMock.set(true);
    mockOrganizerMe(7);
    render(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('organizer-id')).toHaveTextContent('7'));
    expect(mockedApi.get).toHaveBeenCalledWith('/organizers/me');
    expect(mockedApi.get).not.toHaveBeenCalledWith(`/organizers/${USER.id}`);

    mockOrganizerMe(8);
    await act(async () => {
      await ctx.refreshAuth();
    });
    await waitFor(() => expect(screen.getByTestId('organizer-id')).toHaveTextContent('8'));
  });

  it('leaves organizerId null for a non-organizer (403 from /organizers/me)', async () => {
    mockedApi.get.mockImplementation(async (url: string) => {
      if (url === '/organizers/me') {
        const err: any = new Error('forbidden');
        err.response = { status: 403 };
        throw err;
      }
      return { data: USER };
    });
    mockedApi.post.mockResolvedValue({
      data: { user: USER, token: 'tok', remember_me: false },
    });
    render(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
    await act(async () => {
      await ctx.login(USER.email, 'password123');
    });
    expect(screen.getByTestId('organizer-id')).toHaveTextContent('none');
    expect(ctx.user).toEqual(USER);
  });

  it('resetPassword sends token + newPassword only (backend contract)', async () => {
    mockedApi.post.mockResolvedValue({ data: { message: 'Password reset successfully' } });
    render(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
    await act(async () => {
      await ctx.resetPassword('reset-token-123', USER.email, 'brand-new-password-456', 'brand-new-password-456');
    });
    expect(mockedApi.post).toHaveBeenCalledTimes(1);
    expect(mockedApi.post).toHaveBeenCalledWith('/auth/reset-password', {
      token: 'reset-token-123',
      newPassword: 'brand-new-password-456',
    });
  });

  it('resetPassword also accepts the PRD (token, newPassword) signature', async () => {
    mockedApi.post.mockResolvedValue({ data: { message: 'Password reset successfully' } });
    render(
      <AuthProvider>
        <Capture />
      </AuthProvider>,
    );
    await act(async () => {
      await ctx.resetPassword('reset-token-789', 'another-new-password-1');
    });
    expect(mockedApi.post).toHaveBeenCalledWith('/auth/reset-password', {
      token: 'reset-token-789',
      newPassword: 'another-new-password-1',
    });
  });
});

describe('AuthContext step218 state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    hasAuthTokenMock.set(false);
    mockedHasToken.mockImplementation(() => hasAuthTokenMock());
    ctx = null;
  });

  it('restores the session once (no /auth/me refetch loop when user is set)', async () => {
    hasAuthTokenMock.set(true);
    mockOrganizerMe(7);
    render(<AuthProvider><Capture /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('organizer-id')).toHaveTextContent('7'));
    // Give any erroneous user-dependent refetch a chance to fire.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const meCalls = mockedApi.get.mock.calls.filter(([u]) => u === '/auth/me').length;
    expect(meCalls).toBe(1);
    expect(ctx.isAuthenticated).toBe(true);
    expect(ctx.hasRole('organizer')).toBe(true);
    expect(ctx.hasRole('Organizer')).toBe(true);
    expect(ctx.hasRole('admin')).toBe(false);
  });

  it('clears a dead stored token when restore gets 401', async () => {
    hasAuthTokenMock.set(true);
    mockedApi.get.mockRejectedValue(Object.assign(new Error('unauthorized'), { response: { status: 401 } }));
    render(<AuthProvider><Capture /></AuthProvider>);
    await waitFor(() => expect(ctx.loading).toBe(false));
    expect(ctx.user).toBeNull();
    expect(clearAuthToken).toHaveBeenCalled();
  });

  it('useAuthContext outside a provider throws a clear error', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Capture />)).toThrow(/within an AuthProvider/);
    spy.mockRestore();
  });
});
