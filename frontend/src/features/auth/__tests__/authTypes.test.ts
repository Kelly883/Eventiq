import { describe, it, expect } from 'vitest';
// Regression: the old JSDoc index.js exported an object referencing
// undefined identifiers and threw ReferenceError on import.
import * as authTypes from '../types';
import type { AuthResponse, LoginRequest, ResetPasswordRequest } from '../types';

describe('auth types barrel (step 82)', () => {
  it('imports without throwing', () => {
    expect(authTypes).toBeTypeOf('object');
  });

  it('shapes match the backend login/reset payloads', () => {
    const login: LoginRequest = { email: 'a@example.com', password: 'secret123' };
    const reset: ResetPasswordRequest = { token: 'tok', newPassword: 'secret123' };
    const response: AuthResponse = {
      token: 'tok',
      must_change_password: false,
      user: { id: 'u1', email: login.email, name: 'A', role: 'admin', role_id: 1 },
    };
    expect(response.user.role).toBe('admin');
    expect(reset.newPassword).toBe('secret123');
  });
});
