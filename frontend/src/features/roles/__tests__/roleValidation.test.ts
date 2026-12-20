import { describe, it, expect } from 'vitest';
import {
  CreateRoleSchema,
  UpdateRoleSchema,
  PermissionIdsSchema,
  ReasonSchema,
} from '../validation/role';

describe('role validation schemas (step 83)', () => {
  it('accepts a normal role and trims the name', () => {
    expect(CreateRoleSchema.parse({ name: '  support_lead ' })).toEqual({
      name: 'support_lead',
    });
  });

  it('rejects empty and over-long names (backend max 100)', () => {
    expect(CreateRoleSchema.safeParse({ name: '' }).success).toBe(false);
    expect(CreateRoleSchema.safeParse({ name: 'x'.repeat(101) }).success).toBe(false);
    expect(CreateRoleSchema.safeParse({ name: 'x'.repeat(100) }).success).toBe(true);
  });

  it('rejects reserved/privileged names case-insensitively', () => {
    for (const name of ['admin', 'SuperAdmin', ' root ', 'super-admin']) {
      expect(CreateRoleSchema.safeParse({ name }).success).toBe(false);
    }
  });

  it('update schema allows partial payloads but not a reserved rename', () => {
    expect(UpdateRoleSchema.safeParse({}).success).toBe(true);
    expect(UpdateRoleSchema.safeParse({ name: 'admin' }).success).toBe(false);
  });

  it('permission ids must be positive ints or non-empty strings', () => {
    expect(PermissionIdsSchema.safeParse([1, 2]).success).toBe(true);
    expect(PermissionIdsSchema.safeParse([0]).success).toBe(false);
    expect(PermissionIdsSchema.safeParse(['']).success).toBe(false);
  });

  it('reason is optional but capped at 1000 (backend rule)', () => {
    expect(ReasonSchema.safeParse(undefined).success).toBe(true);
    expect(ReasonSchema.safeParse('x'.repeat(1001)).success).toBe(false);
  });
});
