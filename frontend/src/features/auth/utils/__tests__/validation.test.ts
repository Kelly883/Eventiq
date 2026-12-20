import { describe, expect, it } from 'vitest';
// @ts-expect-error JS module without types
import { validateEmail, validatePassword } from '../validation.js';

describe('validateEmail', () => {
  it('accepts valid and rejects invalid', () => {
    expect(validateEmail('a@b.co')).toBe(true);
    expect(validateEmail('not-an-email')).toBe(false);
    expect(validateEmail('a@b')).toBe(false);
    expect(validateEmail('')).toBe(false);
    expect(validateEmail(null)).toBe(false);
  });
});

describe('validatePassword', () => {
  it('accepts policy-compliant password', () => {
    expect(validatePassword('Str0ng!pw')).toEqual({ isValid: true, errors: [] });
  });
  it('rejects weak passwords with errors', () => {
    const r = validatePassword('weak');
    expect(r.isValid).toBe(false);
    expect(r.errors.length).toBeGreaterThan(1);
    expect(validatePassword('').isValid).toBe(false);
  });
});
