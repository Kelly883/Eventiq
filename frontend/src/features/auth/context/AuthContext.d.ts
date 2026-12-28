/// <reference types="react" />
import type { ReactNode, ReactElement } from 'react';

export interface AuthUser {
  id?: number | string;
  name?: string | null;
  email?: string | null;
  roles?: { id?: number; name?: string }[];
  [key: string]: unknown;
}

export interface AuthContextValue {
  user: AuthUser | null;
  isAuthenticated: boolean;
  loading: boolean;
  sessionExpired: boolean;
  organizerId: number | string | null;
  checkAdminAccess: () => boolean;
  hasRole: (role: string) => boolean;
  login: (
    email: string,
    password: string,
    rememberMe?: boolean,
    captchaToken?: string | null,
    twoFactorCode?: string | null,
  ) => Promise<{ user: AuthUser; remember_me: boolean; token?: string }>;
  register: (
    email: string,
    password: string,
    name: string,
    passwordConfirmation?: string | null,
  ) => Promise<unknown>;
  logout: () => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  /** (token, newPassword) or legacy (token, email, password). */
  resetPassword: (token: string, emailOrPassword: string, password?: string) => Promise<void>;
  refreshAuth: () => Promise<void>;
  setSessionExpired: (value: boolean) => void;
  adminSetup: (
    name: string,
    email: string,
    password: string,
    passwordConfirmation: string,
  ) => Promise<unknown>;
  [key: string]: unknown;
}

export declare const AuthProvider: (props: { children: ReactNode }) => ReactElement;
export declare function useAuthContext(): AuthContextValue;
