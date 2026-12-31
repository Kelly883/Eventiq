import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { formatUserDate } from '../../../lib/userPreferences';
import { useAuthContext } from '../../auth/context/AuthContext';
import { scrubSensitiveQueryParams } from '../../../lib/scrubSensitiveQueryParams';
import TwoFactorSettings from '../../admin/components/TwoFactorSettings';
import PasswordVisibilityToggle from '../../auth/components/PasswordVisibilityToggle';
import {
  changePassword,
  deleteAccount,
  downloadAccountExport,
  extractErrorMessage,
  extractFieldErrors,
  fetchOrders,
  fetchProfile,
  fetchSessions,
  isEmailVerified,
  requestEmailChange,
  revokeSession,
  updateProfile,
  uploadAvatar,
  verifyEmailChange,
  type UserOrder,
  type UserProfile,
  type UserSession,
} from '../services/accountApi';

const inputClass =
  'min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50';
const labelClass = 'block text-sm font-medium text-slate-900 mb-1';
const primaryBtn =
  'inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold shadow-sm hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors';
const secondaryBtn =
  'inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors';

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-1 text-sm text-red-600">
      {message}
    </p>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Mirrors backend updateProfile: phone nullable, max 32, this charset.
const PHONE_RE = /^[+0-9][0-9\s\-()]*$/;

/**
 * Password field with the auth family's show/hide toggle
 * (PasswordVisibilityToggle). The relative wrapper is the toggle's
 * positioning ancestor; pr-12 keeps typed text clear of it.
 */
function PasswordInput({
  id,
  label,
  toggleLabel,
  value,
  onChange,
  autoComplete,
  error,
  hint,
}: {
  id: string;
  label: string;
  toggleLabel: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          className={`${inputClass} pr-12`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-invalid={error ? true : undefined}
          required
        />
        <PasswordVisibilityToggle
          visible={visible}
          onClick={() => setVisible((v) => !v)}
          label={toggleLabel}
        />
      </div>
      {hint && !error && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
      <FieldError message={error} />
    </div>
  );
}

function Section({
  title,
  description,
  children,
  danger = false,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      className={`rounded-2xl border shadow-sm p-5 sm:p-6 ${
        danger ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'
      }`}
    >
      {danger && (
        <p className="text-[11px] font-bold uppercase tracking-wide text-red-600">Danger zone</p>
      )}
      <h2 className={`text-lg font-semibold ${danger ? 'mt-1 text-red-700' : 'text-slate-900'}`}>
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const AccountSettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const auth = useAuthContext() as {
    logout?: () => Promise<void>;
    refreshAuth?: () => Promise<void>;
    checkAdminAccess?: () => boolean;
  };

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);

  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | undefined>();
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [emailErrors, setEmailErrors] = useState<Record<string, string>>({});
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const [savingEmail, setSavingEmail] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string>>({});
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  const [sessions, setSessions] = useState<UserSession[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const [orders, setOrders] = useState<UserOrder[] | null>(null);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const [ordersLastPage, setOrdersLastPage] = useState(1);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false);
  const [deleteErrors, setDeleteErrors] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState(false);

  const applyProfile = useCallback((next: UserProfile) => {
    setProfile(next);
    setName(next.name ?? '');
    setPhone(next.phone ?? '');
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      applyProfile(await fetchProfile());
    } catch (error) {
      setLoadError(extractErrorMessage(error, 'Could not load your profile. Please try again.'));
    } finally {
      setLoading(false);
    }
  }, [applyProfile]);

  const loadSessions = useCallback(async () => {
    setSessionsError(null);
    try {
      setSessions(await fetchSessions());
    } catch (error) {
      setSessionsError(extractErrorMessage(error, 'Could not load your sessions.'));
    }
  }, []);

  const loadOrders = useCallback(async (page: number) => {
    setOrdersError(null);
    try {
      const result = await fetchOrders(page);
      setOrders(result.orders);
      setOrdersPage(result.currentPage);
      setOrdersLastPage(result.lastPage);
    } catch (error) {
      setOrdersError(extractErrorMessage(error, 'Could not load your orders.'));
    }
  }, []);

  useEffect(() => {
    void loadProfile();
    void loadSessions();
    void loadOrders(1);
  }, [loadProfile, loadSessions, loadOrders]);

  // Email-change verification landing: /settings/account?token=…
  const [verifyToken] = useState(() => searchParams.get('token'));
  useEffect(() => { scrubSensitiveQueryParams(); }, []);
  const verifyAttempted = useRef(false);
  useEffect(() => {
    if (!verifyToken || verifyAttempted.current) return;
    verifyAttempted.current = true;
    verifyEmailChange(verifyToken)
      .then(async () => {
        setVerifyNotice('Your email address has been verified and updated.');
        showToast('Email verified', 'Your email address has been updated.', 'success');
        await loadProfile();
        await auth.refreshAuth?.().catch(() => {});
      })
      .catch((error) => {
        setVerifyError(
          extractErrorMessage(
            error,
            'This verification link is invalid or has expired. Request a new email change below.',
          ),
        );
      })
      .finally(() => {
        const next = new URLSearchParams(searchParams);
        next.delete('token');
        setSearchParams(next, { replace: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifyToken]);

  useEffect(
    () => () => {
      if (avatarPreview) URL.revokeObjectURL(avatarPreview);
    },
    [avatarPreview],
  );

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingProfile(true);
    setProfileErrors({});
    setProfileSaved(false);
    try {
      const updated = await updateProfile({ name: name.trim(), phone: phone.trim() || null });
      applyProfile(updated);
      setProfileSaved(true);
      showToast('Profile saved', 'Your profile has been updated.', 'success');
      await auth.refreshAuth?.().catch(() => {});
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      setProfileErrors(
        Object.keys(fieldErrors).length > 0
          ? fieldErrors
          : { name: extractErrorMessage(error, 'Could not save your profile.') },
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAvatarError(undefined);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setAvatarError('Choose a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError('Avatar image must be 5 MB or smaller.');
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    setAvatarPreview(previewUrl);
    setUploadingAvatar(true);
    try {
      const updated = await uploadAvatar(file);
      applyProfile(updated);
      showToast('Avatar updated', 'Your profile photo has been updated.', 'success');
      await auth.refreshAuth?.().catch(() => {});
    } catch (error) {
      setAvatarPreview(null);
      const fieldErrors = extractFieldErrors(error);
      setAvatarError(
        fieldErrors.avatar ?? extractErrorMessage(error, 'Could not upload your avatar.'),
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleEmailChange = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingEmail(true);
    setEmailErrors({});
    setEmailNotice(null);
    try {
      await requestEmailChange({ email: newEmail.trim(), password: emailPassword });
      setEmailNotice(
        `We sent a verification link to ${newEmail.trim()}. Your email address only changes once you open that link — until then, keep signing in with ${profile?.email ?? 'your current email'}.`,
      );
      setEmailPassword('');
      showToast('Verification sent', 'Check your new inbox to confirm the change.', 'success');
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      setEmailErrors(
        Object.keys(fieldErrors).length > 0
          ? fieldErrors
          : { email: extractErrorMessage(error, 'Could not request the email change.') },
      );
    } finally {
      setSavingEmail(false);
    }
  };

  const handlePasswordChange = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordErrors({});
    setPasswordSaved(false);
    if (newPassword !== confirmPassword) {
      setPasswordErrors({ password_confirmation: 'The password confirmation does not match.' });
      return;
    }
    setSavingPassword(true);
    try {
      await changePassword({
        current_password: currentPassword,
        password: newPassword,
        password_confirmation: confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSaved(true);
      showToast('Password changed', 'Use your new password next time you sign in.', 'success');
      // Other sessions may have been revoked server-side; refresh the list.
      void loadSessions();
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      setPasswordErrors(
        Object.keys(fieldErrors).length > 0
          ? fieldErrors
          : { current_password: extractErrorMessage(error, 'Could not change your password.') },
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRevokeSession = async (session: UserSession) => {
    setRevokingId(String(session.id));
    try {
      await revokeSession(session.id);
      setSessions((prev) => (prev ?? []).filter((s) => String(s.id) !== String(session.id)));
      setConfirmRevokeId(null);
      showToast('Session revoked', 'That device has been signed out.', 'success');
    } catch (error) {
      showToast(
        'Could not revoke session',
        extractErrorMessage(error, 'Please try again.'),
        'error',
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadAccountExport();
      showToast('Export ready', 'Your account data download has started.', 'success');
    } catch (error) {
      setExportError(extractErrorMessage(error, 'Could not export your data. Please try again.'));
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    setDeleteErrors({});
    if (deleteConfirmText !== 'DELETE') {
      setDeleteErrors({ confirmation: 'Type DELETE to confirm.' });
      return;
    }
    if (!deleteAcknowledged) {
      setDeleteErrors({ acknowledgement: 'Confirm you understand what happens to your data.' });
      return;
    }
    setDeleting(true);
    try {
      await deleteAccount(deletePassword);
      showToast('Account deleted', 'Your account has been deleted.', 'success');
      await auth.logout?.().catch(() => {});
      navigate('/login', { replace: true });
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      setDeleteErrors(
        Object.keys(fieldErrors).length > 0
          ? fieldErrors
          : { password: extractErrorMessage(error, 'Could not delete your account.') },
      );
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <p role="status" className="sr-only">
          Loading your account…
        </p>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            aria-hidden="true"
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
          >
            <div className="h-5 w-1/4 animate-pulse rounded bg-slate-100" />
            <div className="mt-4 space-y-3">
              <div className="h-11 animate-pulse rounded-lg bg-slate-100" />
              <div className="h-11 animate-pulse rounded-lg bg-slate-100" />
              <div className="h-11 w-36 animate-pulse rounded-lg bg-slate-100" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (loadError || !profile) {
    return (
      <div className="bg-white rounded-xl border border-red-200 shadow-sm p-6" role="alert">
        <h2 className="text-lg font-semibold text-slate-900">Account</h2>
        <p className="mt-2 text-sm text-red-700">{loadError ?? 'Could not load your profile.'}</p>
        <button type="button" className={`${secondaryBtn} mt-4`} onClick={() => void loadProfile()}>
          Try again
        </button>
      </div>
    );
  }

  const profileDirty =
    name.trim() !== (profile.name ?? '').trim() || phone.trim() !== (profile.phone ?? '').trim();
  // Submit gating mirrors the backend rules so an empty/invalid form
  // cannot be sent at all (server validation remains the backstop):
  // profile name min 2 / phone charset, email-change valid + different
  // from current + password present, password min 8 max 72 + matching
  // confirmation + current password present.
  const profileValid =
    name.trim().length >= 2 &&
    name.trim().length <= 255 &&
    (phone.trim() === '' || (phone.trim().length <= 32 && PHONE_RE.test(phone.trim())));
  const emailChangeValid =
    EMAIL_RE.test(newEmail.trim()) &&
    newEmail.trim().length <= 255 &&
    newEmail.trim().toLowerCase() !== (profile.email ?? '').trim().toLowerCase() &&
    emailPassword.length > 0;
  const passwordChangeValid =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    newPassword.length <= 72 &&
    confirmPassword === newPassword;
  const passwordMismatch =
    confirmPassword.length > 0 && newPassword.length > 0 && confirmPassword !== newPassword;
  const initials = (profile.name || profile.email || 'U').trim().charAt(0).toUpperCase();
  const avatarSrc = avatarPreview ?? profile.avatar_url;

  return (
    <div className="space-y-6">
      {(profile.created_at || profile.roles.length > 0) && (
        <p className="text-sm text-slate-500">
          {profile.created_at && <>Member since {formatUserDate(profile.created_at)}. </>}
          {profile.roles.length > 0 && <>Roles: {profile.roles.join(', ')}.</>}
        </p>
      )}

      {verifyNotice && (
        <p role="status" className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {verifyNotice}
        </p>
      )}
      {verifyError && (
        <p role="alert" className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {verifyError}
        </p>
      )}

      <Section title="Profile" description="How your name and photo appear on EventIQ.">
        <div className="mb-6 flex flex-wrap items-center gap-4">
          {avatarSrc ? (
            <img
              src={avatarSrc}
              alt="Your profile photo"
              className="h-16 w-16 shrink-0 rounded-full object-cover border border-slate-200"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xl font-bold text-indigo-700"
            >
              {initials}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              aria-label="Upload avatar image"
              onChange={handleAvatarChange}
            />
            <button
              type="button"
              className={secondaryBtn}
              disabled={uploadingAvatar}
              onClick={() => avatarInputRef.current?.click()}
            >
              {uploadingAvatar ? 'Uploading…' : profile.avatar_url ? 'Change photo' : 'Upload photo'}
            </button>
            <p className="mt-1 text-xs text-slate-500">JPEG, PNG, or WebP up to 5 MB. Preview shows before upload finishes.</p>
            <FieldError message={avatarError} />
          </div>
        </div>

        <form onSubmit={handleSaveProfile} className="space-y-4" noValidate>
          <div>
            <label htmlFor="profile-name" className={labelClass}>Name</label>
            <input
              id="profile-name"
              className={inputClass}
              value={name}
              onChange={(e) => { setName(e.target.value); setProfileSaved(false); }}
              autoComplete="name"
              required
            />
            {name.trim().length < 2 && !profileErrors.name && (
              <p className="mt-1 text-xs text-slate-500">Your name needs at least 2 characters.</p>
            )}
            <FieldError message={profileErrors.name} />
          </div>
          <div>
            <label htmlFor="profile-phone" className={labelClass}>Phone (optional)</label>
            <input
              id="profile-phone"
              className={inputClass}
              value={phone}
              onChange={(e) => { setPhone(e.target.value); setProfileSaved(false); }}
              autoComplete="tel"
              inputMode="tel"
              placeholder="+234 …"
            />
            <FieldError message={profileErrors.phone} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className={primaryBtn}
              disabled={savingProfile || !profileDirty || !profileValid}
            >
              {savingProfile ? 'Saving…' : 'Save profile'}
            </button>
            {profileDirty && !savingProfile && (
              <span role="status" className="text-sm font-medium text-amber-700">
                Unsaved changes
              </span>
            )}
            {profileSaved && !profileDirty && (
              <span role="status" className="text-sm text-emerald-700">Profile saved.</span>
            )}
          </div>
        </form>
      </Section>

      <Section
        title="Email address"
        description="Change the email you sign in with. The new address must be verified before it takes effect."
      >
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>
            Current: <span className="break-all font-medium text-slate-900">{profile.email}</span>
          </span>
          {isEmailVerified(profile) ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m5 13 4 4L19 7" />
              </svg>
              Verified
            </span>
          ) : (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
              Not verified yet
            </span>
          )}
        </p>
        <form onSubmit={handleEmailChange} className="space-y-4" noValidate>
          <div>
            <label htmlFor="new-email" className={labelClass}>New email address</label>
            <input
              id="new-email"
              type="email"
              className={inputClass}
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              autoComplete="email"
              required
            />
            <FieldError message={emailErrors.email} />
          </div>
          <PasswordInput
            id="email-change-password"
            label="Current password (to confirm it's you)"
            toggleLabel="current password for email change"
            value={emailPassword}
            onChange={setEmailPassword}
            autoComplete="current-password"
            error={emailErrors.password}
          />
          {emailNotice && (
            <p role="status" className="p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800">
              {emailNotice}
            </p>
          )}
          <button type="submit" className={primaryBtn} disabled={savingEmail || !emailChangeValid}>
            {savingEmail ? 'Sending…' : 'Send verification link'}
          </button>
          {!savingEmail && !emailChangeValid && (
            <p className="text-xs text-slate-500">
              Enter a new email address (different from your current one) and your current
              password to enable this button.
            </p>
          )}
        </form>
      </Section>

      <Section title="Password" description="Change the password you use to sign in.">
        <form onSubmit={handlePasswordChange} className="space-y-4" noValidate>
          <PasswordInput
            id="current-password"
            label="Current password"
            toggleLabel="current password"
            value={currentPassword}
            onChange={setCurrentPassword}
            autoComplete="current-password"
            error={passwordErrors.current_password}
          />
          <PasswordInput
            id="new-password"
            label="New password"
            toggleLabel="new password"
            value={newPassword}
            onChange={setNewPassword}
            autoComplete="new-password"
            error={passwordErrors.password}
            hint="At least 8 characters."
          />
          <PasswordInput
            id="confirm-password"
            label="Confirm new password"
            toggleLabel="password confirmation"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            error={
              passwordErrors.password_confirmation ??
              (passwordMismatch ? 'The password confirmation does not match.' : undefined)
            }
          />
          <div className="flex items-center gap-3">
            <button type="submit" className={primaryBtn} disabled={savingPassword || !passwordChangeValid}>
              {savingPassword ? 'Changing…' : 'Change password'}
            </button>
            {passwordSaved && (
              <span role="status" className="text-sm text-emerald-700">Password changed.</span>
            )}
          </div>
        </form>
      </Section>

      {(auth.checkAdminAccess?.() ||
        profile.roles.some((role) => ['admin', 'superadmin', 'super_admin'].includes(role.toLowerCase()))) && (
        <Section
          title="Two-factor authentication"
          description="Admin accounts can require an authenticator code at sign-in, in addition to the password."
        >
          <TwoFactorSettings />
        </Section>
      )}

      <Section
        title="Signed-in devices"
        description="Sessions currently signed in to your account. Revoke any you don't recognise."
      >
        {sessionsError ? (
          <div role="alert" className="text-sm text-red-700">
            {sessionsError}{' '}
            <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={() => void loadSessions()}>
              Try again
            </button>
          </div>
        ) : sessions === null ? (
          <p className="text-sm text-slate-500">Loading sessions…</p>
        ) : sessions.length === 0 ? (
          <p className="text-sm text-slate-500">No active sessions found.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {sessions.map((session) => (
              <li key={String(session.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900">
                    {session.device_name || 'Unknown device'}
                    {session.is_current && (
                      <span className="ml-2 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-xs font-semibold">
                        This device
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500 break-all">
                    {[session.ip_address, session.user_agent].filter(Boolean).join(' · ') || 'No device details'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {session.last_used_at
                      ? `Last active ${formatUserDate(session.last_used_at, { withTime: true })}`
                      : session.created_at
                        ? `Signed in ${formatUserDate(session.created_at, { withTime: true })}`
                        : ''}
                  </p>
                </div>
                {session.is_current ? (
                  <span className="text-xs text-slate-400">Use Sign out to end this session</span>
                ) : confirmRevokeId === String(session.id) ? (
                  <span className="flex items-center gap-2">
                    <button
                      type="button"
                      className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={revokingId === String(session.id)}
                      onClick={() => void handleRevokeSession(session)}
                    >
                      {revokingId === String(session.id) ? 'Revoking…' : 'Confirm revoke'}
                    </button>
                    <button
                      type="button"
                      className={secondaryBtn}
                      onClick={() => setConfirmRevokeId(null)}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className={secondaryBtn}
                    onClick={() => setConfirmRevokeId(String(session.id))}
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Orders" description="Your ticket orders. Tickets themselves live under My Tickets.">
        {ordersError ? (
          <div role="alert" className="text-sm text-red-700">
            {ordersError}{' '}
            <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={() => void loadOrders(ordersPage)}>
              Try again
            </button>
          </div>
        ) : orders === null ? (
          <p className="text-sm text-slate-500">Loading orders…</p>
        ) : orders.length === 0 ? (
          <p className="text-sm text-slate-500">
            No orders yet. <Link to="/events" className="inline-flex min-h-[44px] items-center text-indigo-600 font-semibold hover:underline">Browse Events</Link>
          </p>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {orders.map((order) => (
                <li key={String(order.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0 break-words">
                    <p className="text-sm font-medium text-slate-900">
                      {order.event?.title || order.event_title || `Order ${order.reference ?? order.id}`}
                    </p>
                    <p className="text-xs text-slate-500">
                      {order.reference ? `#${order.reference} · ` : ''}
                      {order.created_at ? formatUserDate(order.created_at) : ''}
                      {order.status ? ` · ${order.status}` : ''}
                    </p>
                  </div>
                  {order.total != null && (
                    <span className="text-sm font-semibold text-slate-900">
                      {order.currency ? `${order.currency} ` : ''}
                      {order.total}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-indigo-600 hover:underline">
                View my tickets
              </Link>
              {ordersLastPage > 1 && (
                <span className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
                  <button
                    type="button"
                    className={secondaryBtn}
                    disabled={ordersPage <= 1}
                    onClick={() => void loadOrders(ordersPage - 1)}
                  >
                    Previous
                  </button>
                  Page {ordersPage} of {ordersLastPage}
                  <button
                    type="button"
                    className={secondaryBtn}
                    disabled={ordersPage >= ordersLastPage}
                    onClick={() => void loadOrders(ordersPage + 1)}
                  >
                    Next
                  </button>
                </span>
              )}
            </div>
          </>
        )}
      </Section>

      <Section
        title="Your data"
        description="Download a copy of your account data (profile, orders, and tickets) as JSON."
      >
        <button type="button" className={secondaryBtn} disabled={exporting} onClick={() => void handleExport()}>
          {exporting ? 'Preparing…' : 'Download my data'}
        </button>
        <FieldError message={exportError ?? undefined} />
      </Section>

      <Section
        title="Delete account"
        description="This permanently deletes your account and signs you out everywhere."
        danger
      >
        <p className="text-sm text-slate-600">
          Deleting your account removes your profile and sign-in access. Records we must keep for
          legal, tax, and fraud-prevention reasons — such as completed order and payment records —
          are retained for the period the law requires and then deleted or anonymised; they are no
          longer linked to a sign-in. Upcoming tickets tied to this account will no longer be
          accessible, so download or transfer anything you need first, and export your data above
          if you want a copy.
        </p>
        <form onSubmit={handleDeleteAccount} className="mt-4 space-y-4" noValidate>
          <PasswordInput
            id="delete-password"
            label="Current password (to delete account)"
            toggleLabel="current password for account deletion"
            value={deletePassword}
            onChange={setDeletePassword}
            autoComplete="current-password"
            error={deleteErrors.password}
          />
          <div>
            <label htmlFor="delete-confirm" className={labelClass}>
              Type DELETE to confirm
            </label>
            <input
              id="delete-confirm"
              className={inputClass}
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              autoComplete="off"
            />
            <FieldError message={deleteErrors.confirmation} />
          </div>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="h-5 w-5 flex-shrink-0"
              checked={deleteAcknowledged}
              onChange={(e) => setDeleteAcknowledged(e.target.checked)}
            />
            I understand my account will be deleted and legally-required records retained as described above.
          </label>
          <FieldError message={deleteErrors.acknowledgement} />
          <button
            type="submit"
            className="inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold shadow-sm hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
            disabled={deleting || !deletePassword || deleteConfirmText !== 'DELETE' || !deleteAcknowledged}
          >
            {deleting ? 'Deleting…' : 'Delete my account'}
          </button>
          {!deleting && (!deletePassword || deleteConfirmText !== 'DELETE' || !deleteAcknowledged) && (
            <p className="text-xs text-slate-500">
              Enter your password, type DELETE, and tick the acknowledgement to enable this button.
            </p>
          )}
        </form>
      </Section>
    </div>
  );
};

export default AccountSettingsPage;
