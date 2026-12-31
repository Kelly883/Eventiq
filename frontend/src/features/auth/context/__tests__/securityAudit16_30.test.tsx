import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

/**
 * Security audit 2026-12-30 #24/#29: identity transitions reset
 * auth-scoped stores/cache/offline/prefs; stale user cleared when
 * the token disappears in another tab.
 */

const state = vi.hoisted(() => ({
  token: 'token-a' as string | null,
  me: null as any,
}));

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  refreshCsrf: vi.fn(async () => {}),
  showToast: vi.fn(),
}));
vi.mock('../../../../lib/authRoles', () => ({
  getUserRoles: (user: any) => (user?.roles || []).map((r: any) => String(r.name).toLowerCase()),
  isAdminUser: () => false,
}));
vi.mock('../../../../lib/userPreferences', () => ({
  clearUserPreferencesCache: vi.fn(),
}));
vi.mock('../../../accessibility-localization/store/preferencesStores', () => ({
  useAccessibilityPreferencesStore: { getState: () => ({ loadAccessibilityPreferences: vi.fn(async () => {}) }) },
  useLocalizationPreferencesStore: { getState: () => ({ loadLocalizationPreferences: vi.fn(async () => {}) }) },
}));
vi.mock('../../services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => state.token),
  hasAuthToken: vi.fn(() => Boolean(state.token)),
  setAuthToken: vi.fn((t: string) => { state.token = t; }),
  clearAuthToken: vi.fn(() => { state.token = null; }),
  isRememberedSession: vi.fn(() => false),
}));
vi.mock('../../services/resetAuthScopedStores', () => ({
  resetAuthScopedStores: vi.fn(async () => {}),
}));
vi.mock('../../../offline/services/clearOfflineData', () => ({
  clearOfflineData: vi.fn(async () => {}),
}));

import { api } from '../../../../lib/api';
import { clearUserPreferencesCache } from '../../../../lib/userPreferences';
import { resetAuthScopedStores } from '../../services/resetAuthScopedStores';
import { clearOfflineData } from '../../../offline/services/clearOfflineData';
import { AuthProvider, useAuthContext } from '../AuthContext';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
};

const USER_A = { id: 'user-a', email: 'a@example.test', name: 'A', roles: [] };
const USER_B = { id: 'user-b', email: 'b@example.test', name: 'B', roles: [] };

let ctx: any;
const Capture = () => {
  ctx = useAuthContext();
  return <div data-testid="user-id">{ctx.user?.id ?? 'none'}</div>;
};

function mockMe() {
  mockedApi.get.mockImplementation(async (url: string) => {
    if (url === '/auth/me') return { data: state.me };
    if (url === '/organizers/me') {
      const err: any = new Error('forbidden');
      err.response = { status: 403 };
      throw err;
    }
    throw new Error(`unexpected GET ${url}`);
  });
}

function crossTabSessionEstablished() {
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'eventiq-session-event',
    newValue: JSON.stringify({
      type: 'session-established', tabId: 'other-tab', ts: Date.now(),
    }),
  }));
}

describe('security audit #24/#29 identity transitions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    state.token = 'token-a';
    state.me = USER_A;
    ctx = null;
    mockMe();
  });

  it('cross-tab sign-in as a different user resets auth-scoped state', async () => {
    render(<AuthProvider><Capture /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
    vi.mocked(resetAuthScopedStores).mockClear();
    vi.mocked(clearOfflineData).mockClear();
    vi.mocked(clearUserPreferencesCache).mockClear();

    // Another tab signs in as B (token + /auth/me now B).
    state.token = 'token-b';
    state.me = USER_B;
    await act(async () => { crossTabSessionEstablished(); });

    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-b'));
    expect(resetAuthScopedStores).toHaveBeenCalled();
    expect(clearOfflineData).toHaveBeenCalled();
    expect(clearUserPreferencesCache).toHaveBeenCalled();
  });

  it('login resets previous identity stores before establishing the new session', async () => {
    render(<AuthProvider><Capture /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
    vi.mocked(resetAuthScopedStores).mockClear();
    vi.mocked(clearOfflineData).mockClear();

    mockedApi.post.mockResolvedValue({
      data: { user: USER_B, token: 'token-b', remember_me: false },
    });
    await act(async () => { await ctx.login(USER_B.email, 'password123'); });

    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-b'));
    expect(resetAuthScopedStores).toHaveBeenCalled();
    expect(clearOfflineData).toHaveBeenCalled();
  });

  it('token removal in another tab clears the stale user and stores', async () => {
    render(<AuthProvider><Capture /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('user-a'));
    vi.mocked(resetAuthScopedStores).mockClear();

    state.token = null;
    await act(async () => { crossTabSessionEstablished(); });

    await waitFor(() => expect(screen.getByTestId('user-id')).toHaveTextContent('none'));
    expect(resetAuthScopedStores).toHaveBeenCalled();
  });
});
