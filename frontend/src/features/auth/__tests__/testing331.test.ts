import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const refreshCsrf = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
  },
  refreshCsrf: (...a: unknown[]) => refreshCsrf(...a),
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS service
import { authService } from '../services/authService';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
// @ts-ignore JS module
import { validateEmail, validatePassword } from '../utils/validation.js';

describe('step 331 auth testing gaps', () => {
  beforeEach(() => {
    apiGet.mockReset(); apiPost.mockReset(); refreshCsrf.mockReset();
    apiPost.mockResolvedValue({ data: { ok: true } });
    apiGet.mockResolvedValue({ data: { id: 1 } });
    refreshCsrf.mockResolvedValue(undefined);
  });

  it('login refreshes CSRF first and only sends captcha_token when present', async () => {
    const order: string[] = [];
    refreshCsrf.mockImplementation(async () => { order.push('csrf'); });
    apiPost.mockImplementation(async () => { order.push('post'); return { data: {} }; });

    await authService.login('a@b.co', 'secret', true);
    expect(order).toEqual(['csrf', 'post']);
    expect(apiPost).toHaveBeenCalledWith('/auth/login', {
      email: 'a@b.co', password: 'secret', remember_me: true,
    });

    await authService.login('a@b.co', 'secret', false, 'captcha-123');
    expect(apiPost).toHaveBeenLastCalledWith('/auth/login', {
      email: 'a@b.co', password: 'secret', remember_me: false, captcha_token: 'captcha-123',
    });
  });

  it('register defaults password_confirmation to the password; reset sends newPassword only', async () => {
    await authService.register('a@b.co', 'Str0ng!pw', 'Ada');
    expect(apiPost).toHaveBeenCalledWith('/auth/register', {
      email: 'a@b.co', password: 'Str0ng!pw',
      password_confirmation: 'Str0ng!pw', name: 'Ada', terms_accepted: false,
    });

    await authService.resetPassword('tok', 'N3w!pass');
    expect(apiPost).toHaveBeenLastCalledWith('/auth/reset-password', {
      token: 'tok', newPassword: 'N3w!pass',
    });
    expect(refreshCsrf).toHaveBeenCalledTimes(2);
  });

  it('forgot/logout/me hit their endpoints without a CSRF preflight', async () => {
    await authService.forgotPassword('a@b.co');
    expect(apiPost).toHaveBeenCalledWith('/auth/forgot-password', { email: 'a@b.co' });
    await authService.logout();
    expect(apiPost).toHaveBeenLastCalledWith('/auth/logout', null, { skipDeviceToken: true });
    await expect(authService.me()).resolves.toEqual({ id: 1 });
    expect(apiGet).toHaveBeenCalledWith('/auth/me');
    expect(refreshCsrf).not.toHaveBeenCalled();
  });

  it('error mapping survives missing bodies (400/409/null/undefined)', () => {
    // Deliberate deviation kept: validation is 422, and 409/400 with no
    // body must fall back, never render "undefined".
    expect(friendlyErrorMessage({ response: { status: 409, data: {} } }, 'fallback')).toBe('fallback');
    expect(friendlyErrorMessage({ response: { status: 400 } }, 'fallback')).toBe('fallback');
    expect(friendlyErrorMessage({ response: { status: 422, data: { errors: {} } } }, 'fallback')).toBe('fallback');
    expect(friendlyErrorMessage(null, 'fallback')).toBe('fallback');
    expect(friendlyErrorMessage(undefined, 'fallback')).toBe('fallback');
    expect(friendlyErrorMessage({ response: { status: 401, data: { message: 'raw' } } }))
      .toBe('Session expired. Please log in again.');
  });

  it('validators trim email and reject non-string passwords', () => {
    expect(validateEmail('  a@b.co  ')).toBe(true);
    expect(validateEmail('a b@c.co')).toBe(false);
    expect(validatePassword(null).isValid).toBe(false);
    expect(validatePassword(undefined).errors.length).toBeGreaterThan(0);
    expect(validatePassword(12345678).isValid).toBe(false);
  });
});
