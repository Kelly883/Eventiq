import { z } from 'zod';

/**
 * Client-side mirrors of the backend rules (Admin\RoleController):
 * name required, max 100 (PRD said 50; backend is the contract),
 * description max 1000, approval reasons max 1000.
 * Reserved/privileged names are rejected server-side; the client
 * check here only gives immediate feedback, never a security gate.
 */
export const RESERVED_ROLE_NAMES = [
  'admin', 'administrator', 'superadmin', 'super_admin', 'super-admin',
  'super administrator', 'root', 'system', 'owner',
] as const;

export const RoleNameSchema = z
  .string()
  .trim()
  .min(1, 'Role name is required')
  .max(100, 'Role name must be at most 100 characters')
  .refine(
    (name) => !(RESERVED_ROLE_NAMES as readonly string[]).includes(name.toLowerCase()),
    'That role name is reserved',
  );

export const CreateRoleSchema = z.object({
  name: RoleNameSchema,
  description: z.string().max(1000).optional().nullable(),
});

export const UpdateRoleSchema = z.object({
  name: RoleNameSchema.optional(),
  description: z.string().max(1000).optional().nullable(),
});

export const PermissionIdsSchema = z
  .array(z.union([z.number().int().positive(), z.string().min(1)]))
  .max(500);

export const ReasonSchema = z.string().max(1000).optional().nullable();

export type CreateRoleInput = z.infer<typeof CreateRoleSchema>;
export type UpdateRoleInput = z.infer<typeof UpdateRoleSchema>;
