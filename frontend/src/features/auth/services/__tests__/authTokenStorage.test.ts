import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getAuthToken,
  hasAuthToken,
  isRememberedSession,
  setAuthToken,
  clearAuthToken,
} from '../authTokenStorage';

describe('authTokenStorage', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it('stores unchecked login in sessionStorage only', () => {
    setAuthToken('tok-session', false);
    expect(sessionStorage.getItem('auth_token')).toBe('tok-session');
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(getAuthToken()).toBe('tok-session');
    expect(isRememberedSession()).toBe(false);
  });

  it('stores remember-me login in localStorage only (survives new tab)', () => {
    setAuthToken('tok-remember', true);
    expect(localStorage.getItem('auth_token')).toBe('tok-remember');
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    // Simulate new tab / browser restart: sessionStorage empty.
    expect(getAuthToken()).toBe('tok-remember');
    expect(hasAuthToken()).toBe(true);
    expect(isRememberedSession()).toBe(true);
  });

  it('switching modes clears the other store', () => {
    setAuthToken('tok-remember', true);
    setAuthToken('tok-session', false);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(getAuthToken()).toBe('tok-session');

    setAuthToken('tok-remember-2', true);
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(getAuthToken()).toBe('tok-remember-2');
  });

  it('session token wins over stale local token and drops it', () => {
    localStorage.setItem('auth_token', 'stale-local');
    sessionStorage.setItem('auth_token', 'fresh-session');
    expect(getAuthToken()).toBe('fresh-session');
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('throwing setItem gives a clean error and leaves no usable token', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => setAuthToken('tok-throw-1', false)).toThrow(/Unable to store your session/);
    expect(getAuthToken()).toBeNull();
    expect(hasAuthToken()).toBe(false);
  });

  it('a stale copy that cannot be removed does not shadow the new token', () => {
    sessionStorage.setItem('auth_token', 'stale-session-1');
    const original = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (this === sessionStorage) throw new Error('denied');
      return original.call(this, key);
    });
    // Remember-me write succeeds but the stale session copy (which
    // getAuthToken prefers) cannot be removed: clean error, and
    // neither token is usable afterwards.
    expect(() => setAuthToken('tok-remember-new', true)).toThrow(/Unable to store your session/);
    expect(getAuthToken()).toBeNull();
  });

  it('clearAuthToken denylists a token whose removal throws', () => {
    localStorage.setItem('auth_token', 'stale-remember-1');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    clearAuthToken();
    // Physically still stored, but never returned/attached again —
    // a login fallback cannot resurrect it.
    expect(localStorage.getItem('auth_token')).toBe('stale-remember-1');
    expect(getAuthToken()).toBeNull();
    expect(hasAuthToken()).toBe(false);
    expect(isRememberedSession()).toBe(false);
  });

  it('clearAuthToken clears both stores (logout / 401)', () => {
    sessionStorage.setItem('auth_token', 'a');
    localStorage.setItem('auth_token', 'b');
    clearAuthToken();
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(hasAuthToken()).toBe(false);
  });
});
