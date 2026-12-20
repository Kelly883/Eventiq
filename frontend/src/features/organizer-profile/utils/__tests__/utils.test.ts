import { describe, expect, it } from 'vitest';
import { isValidHexColor } from '../index.js';

describe('isValidHexColor', () => {
  it('accepts 3 and 6 digit hex colors', () => {
    expect(isValidHexColor('#fff')).toBe(true);
    expect(isValidHexColor('#FF5733')).toBe(true);
    expect(isValidHexColor('#a1b2c3')).toBe(true);
  });

  it('rejects invalid colors', () => {
    expect(isValidHexColor('red')).toBe(false);
    expect(isValidHexColor('#ff57')).toBe(false);
    expect(isValidHexColor('#gggggg')).toBe(false);
    expect(isValidHexColor('')).toBe(false);
    expect(isValidHexColor(null)).toBe(false);
    expect(isValidHexColor(undefined)).toBe(false);
  });
});
