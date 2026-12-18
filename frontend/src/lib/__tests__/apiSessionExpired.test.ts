import { describe, it, expect, vi } from 'vitest';

vi.mock('../../features/offline/services/deviceToken', () => ({
  getDeviceToken: vi.fn(() => null),
  restoreDeviceToken: vi.fn(async () => {}),
}));
vi.mock('../../features/auth/services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => null),
  clearAuthToken: vi.fn(),
}));

import { shouldDispatchSessionExpired } from '../api';

describe('shouldDispatchSessionExpired', () => {
  it('never fires for guests (guest cart verify must not look like expiry)', () => {
    expect(shouldDispatchSessionExpired({ url: '/cart/verify' }, false)).toBe(false);
    expect(shouldDispatchSessionExpired({ url: '/orders/1' }, false)).toBe(false);
    expect(shouldDispatchSessionExpired(undefined, false)).toBe(false);
  });

  it('never fires for auth endpoints or explicit opt-outs', () => {
    expect(shouldDispatchSessionExpired({ url: '/auth/me' }, true)).toBe(false);
    expect(shouldDispatchSessionExpired({ url: '/cart/verify', skipSessionExpired: true }, true)).toBe(false);
  });

  it('fires for an authenticated request that 401s', () => {
    expect(shouldDispatchSessionExpired({ url: '/checkout/create-payment-intent' }, true)).toBe(true);
    expect(shouldDispatchSessionExpired({ url: '/cart/verify' }, true)).toBe(true);
  });
});
