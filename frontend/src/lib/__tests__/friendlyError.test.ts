import { describe, it, expect } from 'vitest';
import { friendlyErrorMessage } from '../friendlyError';

const err = (status: number, data: { message?: string; errors?: Record<string, unknown> } = {}) =>
  ({ response: { status, data }, message: `Request failed with status code ${status}` });

describe('PRD 298-300 friendlyErrorMessage', () => {
  it('maps status codes to user-friendly copy, never raw axios/server text', () => {
    expect(friendlyErrorMessage(err(401))).toMatch(/Session expired/);
    expect(friendlyErrorMessage(err(403))).toMatch(/Access Denied/);
    expect(friendlyErrorMessage(err(429))).toBe('Too many requests, try again in a minute');
    expect(friendlyErrorMessage(err(500, { message: 'SQLSTATE[42P01] boom' })))
      .toBe('Something went wrong. Please try again.');
    expect(friendlyErrorMessage(err(404))).toMatch(/could not find/i);
  });
  it('shows validation messages for 400/422', () => {
    expect(friendlyErrorMessage(err(422, { errors: { title: ['The title is too long.'] } })))
      .toBe('The title is too long.');
    expect(friendlyErrorMessage(err(400, { message: 'Quantity exceeds capacity' })))
      .toBe('Quantity exceeds capacity');
  });
  it('handles timeout and network failure', () => {
    expect(friendlyErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }))
      .toBe('Request timed out, check your connection');
    expect(friendlyErrorMessage({ message: 'Network Error' }, 'Failed to load. Please try again.'))
      .toBe('Failed to load. Please try again.');
  });
  it('honours per-status overrides', () => {
    expect(friendlyErrorMessage(err(409), 'fallback', { 409: "This adjustment would exceed the tier's allocation" }))
      .toMatch(/exceed the tier/);
  });
});
