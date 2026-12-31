import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import { showToast, showToastWithAction, clearToasts } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import BrandLogo from '../../common/components/BrandLogo';
import { safeRedirectPath, defaultRedirect, normalizeFromPath } from '../utils';
import './LoginPage.css';

const LoginPage = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [networkError, setNetworkError] = useState(false);
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  // Admin 2FA challenge: set only by a 428 { two_factor_required: true }
  // (a bare 428 remains the captcha challenge below).
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const { login, sessionExpired, setSessionExpired } = useAuthContext();

  // Snapshot the arrival state once. Whether the session had expired (or a
  // checkout return was pending) must be captured before the reset below
  // clears it, and the toast must fire exactly once — previously the clear
  // effect depended on `sessionExpired`, so resetting it true→false
  // re-ran clearToasts() and wiped the "Session expired" toast the next
  // effect had just shown. That race made the toast unreliable.
  const arrivedSessionExpiredRef = useRef(sessionExpired);
  const sessionExpiredReturnRef = useRef((() => {
    try {
      return sessionStorage.getItem('session-expired-return');
    } catch {
      return null;
    }
  })());

  // Clear stale authentication UI state when entering the login page —
  // once, on mount only. This prevents session-expired toasts/modals from
  // protected routes persisting here, without clearing toasts this page
  // itself shows afterwards.
  const clearedOnMountRef = useRef(false);
  useEffect(() => {
    if (clearedOnMountRef.current) return;
    clearedOnMountRef.current = true;
    clearToasts();
    if (arrivedSessionExpiredRef.current) {
      setSessionExpired(false);
    }
    try {
      sessionStorage.removeItem('session-expired-return');
    } catch { /* ignore */ }
  }, [setSessionExpired]);

  const toastedOnMountRef = useRef(false);
  useEffect(() => {
    if (toastedOnMountRef.current) return;
    toastedOnMountRef.current = true;
    if (location.state?.message) {
      const fromPath = location.state.from?.pathname || '';
      const isProtectedRoute = location.state.from && (
        fromPath.startsWith('/admin/') ||
        fromPath.startsWith('/dashboard/') ||
        fromPath.startsWith('/organizer/')
      );
      if (isProtectedRoute) {
        showToast('Authentication Required', 'Please log in to access the protected route.', 'info');
      } else {
        showToast('Notice', location.state.message, location.state.messageType || 'warning');
      }
    }

    // Reliable session-expired toast: show it whenever the user landed
    // here because their session expired, whichever redirect path
    // (api interceptor, AuthContext, AdminLayout, ProtectedRoute,
    // checkout return) brought them — not only the checkout flag.
    if (arrivedSessionExpiredRef.current || sessionExpiredReturnRef.current) {
      showToast('Session expired', 'Please log in again to continue.', 'warning');
    }
    // Mount-only: arrival state is snapshotted in refs above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load + explicitly render Turnstile when challenged. The widget div
  // mounts after the script may already be loaded (returning visitor),
  // and cf-turnstile auto-render only runs on script load — without an
  // explicit turnstile.render the challenge area stays blank forever.
  const captchaRef = useRef(null);
  const captchaWidgetIdRef = useRef(null);
  useEffect(() => {
    if (!captchaRequired) return;
    const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
    if (!siteKey) return; // dev with TURNSTILE_ENABLED=false
    const renderWidget = () => {
      if (window.turnstile && captchaRef.current && captchaWidgetIdRef.current === null) {
        try {
          captchaWidgetIdRef.current = window.turnstile.render(captchaRef.current, {
            sitekey: siteKey,
            callback: (token) => setCaptchaToken(token),
            'expired-callback': () => setCaptchaToken(''),
            'error-callback': () => setCaptchaToken(''),
          });
        } catch { /* already rendered */ }
      }
    };
    if (window.turnstile) { renderWidget(); return; }
    if (document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) {
      const t = setInterval(() => { if (window.turnstile) { clearInterval(t); renderWidget(); } }, 200);
      return () => clearInterval(t);
    }
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    script.async = true;
    script.defer = true;
    script.onload = renderWidget;
    document.head.appendChild(script);
  }, [captchaRequired]);

  useEffect(() => {
    window.onTurnstileCallback = (token) => setCaptchaToken(token);
    window.onTurnstileExpired = () => setCaptchaToken('');
    return () => {
      delete window.onTurnstileCallback;
      delete window.onTurnstileExpired;
    };
  }, []);

  // Gate the submit on the same checks handleSubmit runs.
  const formValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    && password.length > 0
    && (!twoFactorRequired || twoFactorCode.trim().length > 0);

  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const twoFactorRef = useRef(null);
  const validateEmail = () => {
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    setFieldErrors((prev) => ({ ...prev, email: valid ? undefined : 'Enter a valid email address.' }));
    return valid;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateEmail()) { emailRef.current?.focus(); return; }
    if (!password) {
      setFieldErrors((prev) => ({ ...prev, password: 'Enter your password.' }));
      passwordRef.current?.focus();
      return;
    }
    if (twoFactorRequired && !twoFactorCode.trim()) {
      setFieldErrors((prev) => ({ ...prev, twoFactorCode: 'Enter the code from your authenticator app.' }));
      twoFactorRef.current?.focus();
      return;
    }
    setLoading(true);
    setError('');
    setFieldErrors({});
    setNetworkError(false);

    try {
      const { user: authenticatedUser } = await login(
        email.trim(), password, rememberMe, captchaToken || undefined,
        twoFactorRequired ? twoFactorCode.trim() : undefined,
      );
      setPassword(''); // PRD 278: never keep the password in state after success
      setTwoFactorCode('');
      // Fresh login is not a session extension: no modal.
      // Ref snapshot: the mount effect already removed the stored flag,
      // so reading sessionStorage here would always miss the return path.
      const fromPath = normalizeFromPath(location.state?.from) || sessionExpiredReturnRef.current || null;
      const redirectTo = safeRedirectPath(
        fromPath,
        authenticatedUser,
        defaultRedirect(authenticatedUser)
      );
      navigate(redirectTo, { replace: true });
    } catch (err) {
      if (!err.response) {
        setNetworkError(true);
        // PRD 305: network toast carries a Retry that resubmits the form.
        showToastWithAction(
          'Network error',
          'Please check your connection and try again.',
          'error',
          'Retry',
          () => handleSubmit({ preventDefault: () => {} }),
        );
      } else if (err.response?.status === 401) {
        setFieldErrors({ password: 'Invalid email or password' });
        if (captchaToken) {
          setCaptchaToken('');
          if (window.turnstile && captchaWidgetIdRef.current !== null) {
            try { window.turnstile.reset(captchaWidgetIdRef.current); } catch { /* ignore */ }
          }
        }
      } else if (err.response?.status === 429) {
        const retryAfter = Number(err.response.headers?.['retry-after']);
        const minutes = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.max(1, Math.ceil(retryAfter / 60)) : null;
        showToast('Too many attempts',
          minutes ? `Too many attempts, try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
            : 'Too many attempts. Please wait and try again.',
          'warning');
        if (err.response?.data?.captcha_required) setCaptchaRequired(true);
      } else if (err.response?.status === 422) {
        const errors = err.response.data?.errors ?? {};
        const codeError = errors.two_factor_code?.[0] || errors.code?.[0];
        if (codeError) setTwoFactorRequired(true);
        setFieldErrors({
          email: errors.email?.[0],
          twoFactorCode: codeError,
          password: codeError ? undefined : (errors.password?.[0] || err.response.data?.message),
        });
      } else if (err.response?.status === 419) {
        setError('Security token expired. Please refresh the page and try again.');
      } else if (err.response?.status === 428 && err.response?.data?.two_factor_required) {
        // Admin 2FA challenge (not captcha): reveal the code field and
        // resubmit the same credentials with two_factor_code. A repeat
        // 428 after a code was sent means that code was not accepted.
        const alreadyChallenged = twoFactorRequired;
        setTwoFactorRequired(true);
        setTwoFactorCode('');
        setFieldErrors(alreadyChallenged
          ? { twoFactorCode: 'That code was not accepted. Check your authenticator app and try again.' }
          : {});
        setError('');
        setTimeout(() => twoFactorRef.current?.focus(), 0);
      } else if (err.response?.status === 428) {
        setCaptchaRequired(true);
        setError('Please complete the captcha to continue.');
        // Reset token so next submit forces a fresh challenge
        setCaptchaToken('');
        // Re-render Turnstile widget
        if (window.turnstile && captchaWidgetIdRef.current !== null) {
          try { window.turnstile.reset(captchaWidgetIdRef.current); } catch { /* ignore */ }
        }
      } else {
        // PRD 305: 5xx/server text never reaches the UI.
        setError(friendlyErrorMessage(err, 'Invalid email or password.'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div aria-hidden="true" className="login-page__orb login-page__orb--indigo" />
      <div aria-hidden="true" className="login-page__orb login-page__orb--violet" />

      <section className="login-page__content">
        <div className="login-page__brand-row">
          <Link to="/" className="login-page__brand" aria-label="EventIQ home">
            <BrandLogo />
          </Link>
          <span className="login-page__secure-badge">
            Secure sign-in
          </span>
        </div>

        <div className="login-page__card">
          <div className="login-page__intro">
            <p>Your EventIQ account</p>
            <h1>Welcome back</h1>
            <p>Sign in to find events and manage your tickets, or to host and run your own events.</p>
          </div>

          <form onSubmit={handleSubmit} className="login-page__form" aria-busy={loading} noValidate>
            <div className="login-page__field">
              <label htmlFor="login-email">
                Email address
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                value={email}
                ref={emailRef}
                onChange={(e) => { setEmail(e.target.value); setFieldErrors((prev) => ({ ...prev, email: undefined })); }}
                onBlur={() => { if (email.trim()) validateEmail(); }}
                className="login-page__input"
                required
                disabled={loading}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
                autoComplete="email"
                spellCheck={false}
                placeholder="you@example.com…"
              />
              {fieldErrors.email && (
                <p id="login-email-error" role="alert" className="login-page__error">{fieldErrors.email}</p>
              )}
            </div>

            <div className="login-page__field">
              <div className="login-page__field-header">
                <label htmlFor="login-password">
                  Password
                </label>
                <Link to="/forgot-password" className="login-page__text-link">
                  Forgot password?
                </Link>
              </div>
              <div className="login-page__password-field">
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  ref={passwordRef}
                  onChange={(e) => { setPassword(e.target.value); setFieldErrors((prev) => ({ ...prev, password: undefined })); setError(''); }}
                  className={`login-page__input ${error ? 'login-page__input--error' : ''}`}
                  required
                  disabled={loading}
                  autoComplete="current-password"
                  aria-invalid={Boolean(error || fieldErrors.password)}
                  aria-describedby={error || fieldErrors.password ? 'login-error' : undefined}
                  placeholder="Enter your password…"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  disabled={loading}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="login-page__password-toggle"
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              {(error || fieldErrors.password) && (
                <p id="login-error" role="alert" className="login-page__error">
                  {fieldErrors.password || error}
                </p>
              )}
            </div>

            {twoFactorRequired && (
              <div className="login-page__field">
                <label htmlFor="login-two-factor-code">
                  Two-factor code
                </label>
                <input
                  id="login-two-factor-code"
                  name="two_factor_code"
                  type="text"
                  value={twoFactorCode}
                  ref={twoFactorRef}
                  onChange={(e) => { setTwoFactorCode(e.target.value); setFieldErrors((prev) => ({ ...prev, twoFactorCode: undefined })); setError(''); }}
                  className="login-page__input"
                  required
                  disabled={loading}
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.twoFactorCode)}
                  aria-describedby={fieldErrors.twoFactorCode ? 'login-two-factor-error' : undefined}
                  placeholder="6-digit code or recovery code…"
                />
                <p style={{ margin: 0, color: '#475569', fontSize: 14 }}>
                  This admin account requires a two-factor code to finish signing in.
                </p>
                {fieldErrors.twoFactorCode && (
                  <p id="login-two-factor-error" role="alert" className="login-page__error">{fieldErrors.twoFactorCode}</p>
                )}
              </div>
            )}

            <label className="login-page__remember">
              <input
                name="remember-me"
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                disabled={loading}
                className="login-page__checkbox"
              />
              Keep me signed in on this device
            </label>

            {captchaRequired && (
              <div className="login-page__captcha" style={{ margin: '12px 0' }}>
                {import.meta.env.VITE_TURNSTILE_SITE_KEY ? (
                  <div ref={captchaRef} className="cf-turnstile" />
                ) : import.meta.env.DEV ? (
                  <p style={{ fontSize: 12, color: '#666' }}>
                    Captcha required after 2 fails (dev: set <code>TURNSTILE_ENABLED=false</code> to disable, or set <code>VITE_TURNSTILE_SITE_KEY</code> for prod).
                    <input
                      aria-label="Dev captcha token"
                      placeholder="dev captcha_token"
                      value={captchaToken}
                      onChange={(e) => setCaptchaToken(e.target.value)}
                      style={{ display: 'block', marginTop: 8, width: '100%' }}
                    />
                  </p>
                ) : (
                  <p role="alert" style={{ fontSize: 12, color: '#666' }}>
                    Verification is unavailable right now. Please try again later.
                  </p>
                )}
              </div>
            )}

            {networkError && (
              <div role="alert" className="login-page__error">
                Network error. Please check your connection.{' '}
                <button type="submit" className="login-page__text-link" disabled={loading || !formValid}>Retry</button>{' '}
                <button type="button" className="login-page__text-link" onClick={() => setNetworkError(false)}>Dismiss</button>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !formValid || (captchaRequired && import.meta.env.VITE_TURNSTILE_SITE_KEY && !captchaToken)}
              className="login-page__submit"
            >
              {loading && <span aria-hidden="true" className="login-page__spinner" />}
              {loading ? 'Signing in…' : twoFactorRequired ? 'Verify code and sign in' : 'Sign in to EventIQ'}
            </button>
          </form>

          <div className="login-page__signup">
            Need an account?{' '}
            <Link
              to="/register"
              state={location.state?.from ? { from: location.state.from } : undefined}
              className="login-page__text-link"
            >
              Create an account
            </Link>
          </div>
        </div>

        <p className="login-page__security-note">
          Your account is protected with secure authentication.
        </p>
      </section>
    </div>
  );
};

export default LoginPage;
