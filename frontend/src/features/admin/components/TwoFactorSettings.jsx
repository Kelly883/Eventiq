import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { authService } from '../../auth/services/authService';
import PasswordVisibilityToggle from '../../auth/components/PasswordVisibilityToggle';

/** Current-password field with the auth family's show/hide toggle. */
function PasswordInput({ id, label, toggleLabel, value, onChange, disabled, placeholder }) {
  const [visible, setVisible] = React.useState(false);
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
          autoComplete="current-password"
          required
          disabled={disabled}
          placeholder={placeholder}
        />
        <PasswordVisibilityToggle
          visible={visible}
          onClick={() => setVisible((v) => !v)}
          disabled={disabled}
          label={toggleLabel}
        />
      </div>
    </div>
  );
}

/**
 * Admin two-factor (TOTP) setup / confirm / disable.
 *
 * Backend contract (admin bearer token attached by the shared api
 * interceptor):
 *   POST /api/auth/2fa/setup   { password } -> { secret, otpauth_uri }
 *   POST /api/auth/2fa/confirm { password, code } -> { recovery_codes[] }
 *   POST /api/auth/2fa/disable { password, code }
 * There is no status endpoint in the contract, so this section does not
 * claim to know whether 2FA is currently on: it offers setup, and a
 * disable form for admins who already enabled it. The secret and the
 * recovery codes live only in component state and are cleared on
 * cancel/done/disable — never persisted to storage.
 */

const inputClass =
  'min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base sm:text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50';
const labelClass = 'block text-sm font-medium text-slate-900 mb-1';
const primaryBtn =
  'inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold shadow-sm hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors';
const secondaryBtn =
  'inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors';

function errorMessage(err, fallback) {
  const data = err?.response?.data;
  const fieldError = data?.errors?.code?.[0] || data?.errors?.password?.[0];
  if (fieldError) return fieldError;
  if (err?.response?.status === 403) return 'Two-factor authentication is available to admin accounts only.';
  // Only surface short server messages; never render raw 5xx text.
  if (err?.response?.status && err.response.status < 500 && typeof data?.message === 'string') {
    return data.message;
  }
  return fallback;
}

const TwoFactorSettings = () => {
  // idle -> setup (secret shown, awaiting confirm) -> recovery (codes shown)
  const [phase, setPhase] = React.useState('idle');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [secret, setSecret] = React.useState('');
  const [otpauthUri, setOtpauthUri] = React.useState('');
  const [confirmCode, setConfirmCode] = React.useState('');
  const [setupPassword, setSetupPassword] = React.useState('');
  const [recoveryCodes, setRecoveryCodes] = React.useState([]);
  const [showDisable, setShowDisable] = React.useState(false);
  const [disablePassword, setDisablePassword] = React.useState('');
  const [disableCode, setDisableCode] = React.useState('');

  const clearSetup = () => {
    setSecret('');
    setOtpauthUri('');
    setConfirmCode('');
    setSetupPassword('');
  };

  const startSetup = async () => {
    if (!setupPassword) {
      setError('Enter your current password to set up two-factor authentication.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await authService.setupTwoFactor(setupPassword);
      setSecret(data?.secret ?? '');
      setOtpauthUri(data?.otpauth_uri ?? '');
      setPhase('setup');
    } catch (err) {
      setError(errorMessage(err, 'Could not start two-factor setup. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async (event) => {
    event.preventDefault();
    if (!confirmCode.trim()) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = await authService.confirmTwoFactor(setupPassword, confirmCode.trim());
      setSetupPassword('');
      setRecoveryCodes(Array.isArray(data?.recovery_codes) ? data.recovery_codes : []);
      clearSetup();
      setPhase('recovery');
    } catch (err) {
      setError(errorMessage(err, 'That code was not accepted. Check your authenticator app and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const disable = async (event) => {
    event.preventDefault();
    if (!disablePassword || !disableCode.trim()) {
      setError('Enter your password and a two-factor code to disable two-factor authentication.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await authService.disableTwoFactor(disablePassword, disableCode.trim());
      setDisablePassword('');
      setDisableCode('');
      setShowDisable(false);
      setPhase('idle');
      setNotice('Two-factor authentication has been disabled for your account.');
    } catch (err) {
      setError(errorMessage(err, 'Could not disable two-factor authentication. Check your password and code.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Protect this admin account with a code from an authenticator app (for example Google
        Authenticator or Authy). Once enabled, signing in asks for that code after your password.
      </p>

      {notice && (
        <p role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </p>
      )}

      {phase === 'idle' && (
        <div className="space-y-3">
          <PasswordInput
            id="two-factor-setup-password"
            label="Current password (to set up two-factor)"
            toggleLabel="current password for two-factor setup"
            value={setupPassword}
            onChange={setSetupPassword}
            disabled={busy}
            placeholder="Current password…"
          />
        <div className="flex flex-wrap gap-3">
          <button type="button" className={primaryBtn} disabled={busy || !setupPassword} onClick={() => void startSetup()}>
            {busy ? 'Starting…' : 'Set up two-factor authentication'}
          </button>
          <button
            type="button"
            className={secondaryBtn}
            disabled={busy}
            aria-expanded={showDisable}
            onClick={() => { setShowDisable((open) => !open); setError(''); }}
          >
            {showDisable ? 'Cancel disabling' : 'Disable two-factor authentication'}
          </button>
        </div>
        </div>
      )}

      {phase === 'setup' && (
        <form onSubmit={confirmSetup} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">
            Scan this QR code with your authenticator app, or enter the secret key manually, then
            confirm with the 6-digit code the app shows. Two-factor authentication is not active
            until you confirm.
          </p>
          {otpauthUri && (
            <div className="flex justify-start">
              <QRCodeSVG value={otpauthUri} size={192} aria-label="Two-factor setup QR code" role="img" />
            </div>
          )}
          {secret && (
            <div>
              <span className={labelClass}>Secret key (manual entry)</span>
              <code className="block break-all rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900">
                {secret}
              </code>
            </div>
          )}
          <div>
            <label htmlFor="two-factor-confirm-code" className={labelClass}>
              Confirmation code
            </label>
            <input
              id="two-factor-confirm-code"
              className={inputClass}
              value={confirmCode}
              onChange={(e) => setConfirmCode(e.target.value)}
              autoComplete="one-time-code"
              inputMode="numeric"
              spellCheck={false}
              required
              disabled={busy}
              placeholder="6-digit code…"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className={primaryBtn} disabled={busy || !confirmCode.trim()}>
              {busy ? 'Confirming…' : 'Confirm and enable'}
            </button>
            <button
              type="button"
              className={secondaryBtn}
              disabled={busy}
              onClick={() => { clearSetup(); setPhase('idle'); setError(''); }}
            >
              Cancel setup
            </button>
          </div>
        </form>
      )}

      {phase === 'recovery' && (
        <div className="space-y-4">
          <p role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
            Two-factor authentication is now enabled for your account.
          </p>
          {recoveryCodes.length > 0 && (
            <div>
              <p className="text-sm font-medium text-slate-900">Recovery codes</p>
              <p className="mt-1 text-sm text-slate-600">
                Save these somewhere safe now — they are shown only once. Each code can be used
                once to sign in if you lose access to your authenticator app.
              </p>
              <ul className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {recoveryCodes.map((code) => (
                  <li key={code}>
                    <code className="block break-all rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900">
                      {code}
                    </code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <button
            type="button"
            className={primaryBtn}
            onClick={() => { setRecoveryCodes([]); setPhase('idle'); }}
          >
            I have saved my recovery codes
          </button>
        </div>
      )}

      {phase === 'idle' && showDisable && (
        <form onSubmit={disable} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">
            Disabling removes the code requirement at sign-in. Confirm with your password and a
            current two-factor (or recovery) code.
          </p>
          <PasswordInput
            id="two-factor-disable-password"
            label="Current password (to disable two-factor)"
            toggleLabel="current password for disabling two-factor"
            value={disablePassword}
            onChange={setDisablePassword}
            disabled={busy}
          />
          <div>
            <label htmlFor="two-factor-disable-code" className={labelClass}>
              Two-factor code (to disable)
            </label>
            <input
              id="two-factor-disable-code"
              className={inputClass}
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              autoComplete="one-time-code"
              spellCheck={false}
              required
              disabled={busy}
              placeholder="6-digit code or recovery code…"
            />
          </div>
          <button
            type="submit"
            className="inline-flex min-h-[44px] items-center justify-center px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-semibold shadow-sm hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
            disabled={busy || !disablePassword || !disableCode.trim()}
          >
            {busy ? 'Disabling…' : 'Disable two-factor authentication'}
          </button>
        </form>
      )}
    </div>
  );
};

export default TwoFactorSettings;
