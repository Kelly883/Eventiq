import { describe, it, expect } from 'vitest';
import { fraudErrorMessage } from '../fraudApi';

const err = (status: number, data: object = {}) => ({ response: { status, data } });

describe('PRD 302 fraudErrorMessage', () => {
  it('never leaks server 5xx text', () => {
    expect(fraudErrorMessage(err(500, { message: 'SQLSTATE[42P01] boom' }), 'fallback'))
      .toBe('Something went wrong. Please try again.');
  });
  it('maps 429/403/404 to friendly copy', () => {
    expect(fraudErrorMessage(err(429), 'fallback')).toMatch(/Too many requests/i);
    expect(fraudErrorMessage(err(403), 'fallback')).toMatch(/Access Denied/i);
    expect(fraudErrorMessage(err(404), 'fallback')).toMatch(/not found|could not find/i);
  });
  it('shows validation messages for 422', () => {
    expect(fraudErrorMessage(err(422, { errors: { note: ['Note is too long.'] } }), 'fallback'))
      .toBe('Note is too long.');
  });
});
