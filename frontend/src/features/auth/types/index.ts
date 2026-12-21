/**
 * Auth API shapes (backend AuthController login/me responses).
 * Role is the legacy role string; seeded roles are attendee/organizer/
 * admin, and superadmin is recognised by the backend privilege checks.
 */
export type UserRole = 'attendee' | 'organizer' | 'admin' | 'superadmin';

export interface AuthRole {
  id: number;
  name: string;
  description?: string | null;
  isSystemRole?: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole | string;
  role_id?: number | null;
  roles?: AuthRole[];
  roleRelation?: AuthRole | null;
}

export interface AuthResponse {
  token: string;
  user: User;
  must_change_password?: boolean;
  remember_me?: boolean;
  expires_at?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  rememberMe?: boolean;
}

export interface RegisterRequest {
  email: string;
  password: string;
  name: string;
}

export interface ResetPasswordRequest {
  token: string;
  newPassword: string;
}

/** PRD step 82: session shape (token material never leaves the server). */
export interface Session {
  id: string;
  userId: string;
  deviceName?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  lastActivityAt?: string | null;
  expiresAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** PRD step 82: reset-token metadata only — the token itself is never typed/returned. */
export interface PasswordResetToken {
  id: string;
  userId: string;
  expiresAt: string;
  usedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}
