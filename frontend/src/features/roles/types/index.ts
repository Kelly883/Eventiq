export type PermissionCategory =
  | 'event_management'
  | 'ticket_management'
  | 'analytics'
  | 'user_management'
  | 'platform_admin';

export type RiskLevel = 'low' | 'medium' | 'high';

export type PermissionRequestStatus = 'pending' | 'approved' | 'denied';

/** GET /admin/roles row (RoleController): integer id, nullable description. */
export interface Role {
  id: number;
  name: string;
  description: string | null;
  permissions: string[];
  isSystemRole: boolean;
  users_count?: number;
  created_at?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** GET /admin/permissions row; category/riskLevel are nullable columns. */
export interface Permission {
  id: number;
  name: string;
  description: string | null;
  category?: PermissionCategory | string | null;
  riskLevel?: RiskLevel | string | null;
  created_at?: string | null;
  createdAt?: string | null;
}

/** GET /admin/audit-logs row (admin AuditLogResource). */
export interface AuditLog {
  id: string;
  userId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  description?: string | null;
  status?: string | null;
  complianceClassification?: string | null;
  metadata?: Record<string, unknown>;
  changedFields?: unknown;
  ipAddress?: string | null;
  performedByName?: string | null;
  createdAt: string | null;
  // Legacy embedded shapes, present only on older payloads.
  admin?: { id: string; name: string; email: string };
  targetUser?: { id: string; name: string; email: string };
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string;
}

export interface PermissionRequest {
  id: number | string;
  userId: string;
  permissionId: number | string;
  status: PermissionRequestStatus;
  reason?: string | null;
  approvedBy?: {
    id: string;
    name: string;
    email: string;
  } | string | null;
  approvalReason?: string | null;
  createdAt: string | null;
  resolvedAt?: string | null;
  user?: { id: string; name?: string; email?: string } | null;
  permission?: { id: number | string; name?: string } | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  permission_count?: number;
  created_at?: string;
  permissions?: Array<{ id?: string; name: string }>;
  updated_at?: string;
}

export interface AuditLogEntry {
  id: string;
  createdAt: string;
  adminName?: string;
  user?: { name?: string };
  targetUser?: { name?: string };
  target_id?: string;
  action: string;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string;
}

export interface PermissionItem {
  name: string;
  description?: string;
  enabled?: boolean;
}

export type SortDirection = 'asc' | 'desc';

export interface SortState {
  key: string;
  direction: SortDirection;
}

export interface RoleColor {
  bg: string;
  text: string;
  border: string;
}

export interface OptimisticUpdate {
  userId: string;
}
