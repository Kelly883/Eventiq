import { describe, it, expect, beforeEach } from 'vitest';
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

  it('clearAuthToken clears both stores (logout / 401)', () => {
    sessionStorage.setItem('auth_token', 'a');
    localStorage.setItem('auth_token', 'b');
    clearAuthToken();
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(hasAuthToken()).toBe(false);
  });
});
