import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const authState = {
  login: vi.fn(),
  sessionExpired: false,
  setSessionExpired: vi.fn(),
};

vi.mock('../../context/AuthContext', () => ({
  useAuthContext: () => authState,
}));
vi.mock('../../../../lib/api', () => ({
  showToast: vi.fn(),
  clearToasts: vi.fn(),
}));
vi.mock('../../../common/components/BrandLogo', () => ({
  default: () => <div>logo</div>,
}));

import { showToast, clearToasts } from '../../../../lib/api';
// @ts-ignore -- JS module without declarations
import LoginPage from '../LoginPage';

const toast = showToast as unknown as ReturnType<typeof vi.fn>;
const clear = clearToasts as unknown as ReturnType<typeof vi.fn>;

const renderLogin = () =>
  render(
    <MemoryRouter initialEntries={['/login']}>
      <LoginPage />
    </MemoryRouter>,
  );

describe('LoginPage session-expired toast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    authState.sessionExpired = false;
  });

  it('shows the toast once and does not clear it when sessionExpired flips false', async () => {
    authState.sessionExpired = true;
    const { rerender } = renderLogin();

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Session expired',
        'Please log in again to continue.',
        'warning',
      ),
    );
    // Stale toasts are cleared before the fresh one is shown.
    expect(clear.mock.invocationCallOrder[0]).toBeLessThan(toast.mock.invocationCallOrder[0]);
    expect(authState.setSessionExpired).toHaveBeenCalledWith(false);

    // The reset re-renders with sessionExpired=false — previously this
    // re-ran clearToasts() and wiped the toast just shown.
    authState.sessionExpired = false;
    rerender(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(clear).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('shows the toast for a checkout session-expired return', async () => {
    sessionStorage.setItem('session-expired-return', '/checkout');
    renderLogin();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        'Session expired',
        'Please log in again to continue.',
        'warning',
      ),
    );
    expect(sessionStorage.getItem('session-expired-return')).toBeNull();
  });

  it('shows no session toast on an ordinary visit to /login', async () => {
    renderLogin();
    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    expect(toast).not.toHaveBeenCalledWith(
      'Session expired',
      expect.anything(),
      expect.anything(),
    );
  });
});
