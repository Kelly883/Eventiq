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
