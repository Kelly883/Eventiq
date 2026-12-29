import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../offlineTicketStore', () => ({
  offlineTicketStore: {
    setMetadata: vi.fn(async () => {}),
    getMetadata: vi.fn(async () => null),
    deleteMetadata: vi.fn(async () => {}),
  },
}));

describe('getDeviceToken', () => {
  afterEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('fails closed without WebCrypto instead of using Math.random', async () => {
    Object.defineProperty(window, 'crypto', { value: {}, configurable: true });
    const { getDeviceToken } = await import('../deviceToken');
    expect(() => getDeviceToken()).toThrow(/WebCrypto is unavailable/);
  });

  it('mints a 64-hex token with WebCrypto and persists it', async () => {
    const { webcrypto } = await import('node:crypto');
    Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
    const { getDeviceToken } = await import('../deviceToken');
    const token = getDeviceToken();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(getDeviceToken()).toBe(token);
    expect(localStorage.getItem('eventiqDeviceToken')).toBe(token);
    // No window global accessor for the device identity.
    expect((window as unknown as Record<string, unknown>).EventiqDevice).toBeUndefined();
  });
});
