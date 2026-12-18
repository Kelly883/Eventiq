import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import { showToast, clearToasts } from '../../../lib/api';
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
  const [captchaRequired, setCaptchaRequired] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const { login, sessionExpired, setSessionExpired } = useAuthContext();

  // Clear stale authentication UI state when entering the login page.
  // This prevents session-expired toasts/modals from protected routes from
  // persisting on the login page, while preserving login-form-specific errors.
  useEffect(() => {
    // Clear all visible toasts (e.g., "Session Expired" toast from ProtectedRoute)
    clearToasts();

    // Reset sessionExpired state - the login page should start clean.
    // A failed login attempt will set its own error via the form's error state.
    if (sessionExpired) {
      setSessionExpired(false);
    }

    // Clear any stored session-expired-return flag
    try {
      sessionStorage.removeItem('session-expired-return');
    } catch { /* ignore */ }
  }, [sessionExpired, setSessionExpired]);

  const sessionExpiredReturn = (() => {
    try {
      return sessionStorage.getItem('session-expired-return');
    } catch {
      return null;
    }
  })();

  useEffect(() => {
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

    if (sessionExpiredReturn) {
      showToast('Session expired', 'Please log in again to continue.', 'warning');
    }
  }, [location.state?.message, location.state?.messageType, location.state?.from, sessionExpiredReturn]);

  useEffect(() => {
    if (sessionExpiredReturn) {
      try { sessionStorage.removeItem('session-expired-return'); } catch { /* ignore */ }
    }
  }, [sessionExpiredReturn]);

  // Load Turnstile when challenged
  useEffect(() => {
    if (!captchaRequired) return;
    const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
    if (!siteKey) return; // dev with TURNSTILE_ENABLED=false
    if (document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) return;
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }, [captchaRequired]);

  useEffect(() => {
    window.onTurnstileCallback = (token) => setCaptchaToken(token);
    window.onTurnstileExpired = () => setCaptchaToken('');
    return () => {
      delete window.onTurnstileCallback;
      delete window.onTurnstileExpired;
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const { user: authenticatedUser } = await login(email, password, rememberMe, captchaToken || undefined);
      window.dispatchEvent(new CustomEvent('session-extended'));
      const fromPath = normalizeFromPath(location.state?.from) || sessionExpiredReturn || null;
      const redirectTo = safeRedirectPath(
        fromPath,
        authenticatedUser,
        defaultRedirect(authenticatedUser)
      );
      navigate(redirectTo, { replace: true });
    } catch (err) {
      if (err.response?.status === 419) {
        setError('Security token expired. Please refresh the page and try again.');
      } else if (err.response?.status === 428) {
        setCaptchaRequired(true);
        setError('Please complete the captcha to continue.');
        // Reset token so next submit forces a fresh challenge
        setCaptchaToken('');
        // Re-render Turnstile widget
        if (window.turnstile) {
          try { window.turnstile.reset(); } catch { /* ignore */ }
        }
      } else {
        setError(
          err.response?.data?.message ||
          err.message ||
          'Invalid email or password.'
        );
        // If backend ever returns 429 for login throttle, also show captcha next time
        if (err.response?.status === 429 && err.response?.data?.captcha_required) {
          setCaptchaRequired(true);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div aria-hidden="true" className="login-page__orb login-page__orb--coral" />
      <div aria-hidden="true" className="login-page__orb login-page__orb--teal" />

      <section className="login-page__content">
        <div className="login-page__brand-row">
          <Link to="/" className="login-page__brand" aria-label="eventIQ home">
            <BrandLogo />
          </Link>
          <span className="login-page__secure-badge">
            Secure sign-in
          </span>
        </div>

        <div className="login-page__card">
          <div className="login-page__intro">
            <p>Your Event Workspace</p>
            <h1>Welcome back</h1>
            <p>Sign in to manage events, tickets, and check-ins.</p>
          </div>

          <form onSubmit={handleSubmit} className="login-page__form" aria-busy={loading}>
            <div className="login-page__field">
              <label htmlFor="login-email">
                Email address
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="login-page__input"
                required
                disabled={loading}
                autoComplete="email"
                spellCheck={false}
                placeholder="you@example.com…"
              />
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
                  onChange={(e) => setPassword(e.target.value)}
                  className={`login-page__input ${error ? 'login-page__input--error' : ''}`}
                  required
                  disabled={loading}
                  autoComplete="current-password"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'login-error' : undefined}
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
              {error && (
                <p id="login-error" role="alert" className="login-page__error">
                  {error}
                </p>
              )}
            </div>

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
                  <div
                    className="cf-turnstile"
                    data-sitekey={import.meta.env.VITE_TURNSTILE_SITE_KEY}
                    data-callback="onTurnstileCallback"
                    data-expired-callback="onTurnstileExpired"
                  />
                ) : (
                  <p style={{ fontSize: 12, color: '#666' }}>
                    Captcha required after 2 fails (dev: set <code>TURNSTILE_ENABLED=false</code> to disable, or set <code>VITE_TURNSTILE_SITE_KEY</code> for prod).
                    <input
                      placeholder="dev captcha_token"
                      value={captchaToken}
                      onChange={(e) => setCaptchaToken(e.target.value)}
                      style={{ display: 'block', marginTop: 8, width: '100%' }}
                    />
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || (captchaRequired && import.meta.env.VITE_TURNSTILE_SITE_KEY && !captchaToken)}
              className="login-page__submit"
            >
              {loading && <span aria-hidden="true" className="login-page__spinner" />}
              {loading ? 'Signing in…' : 'Sign in to Eventiq'}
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
