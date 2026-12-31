import React, { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import BrandLogo from '../../common/components/BrandLogo';
import PasswordStrengthMeter from '../components/PasswordStrengthMeter';
import { api, showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { scrubSensitiveQueryParams } from '../../../lib/scrubSensitiveQueryParams';
import './AuthPage.css';

const ResetPasswordPage = () => {
  const [searchParams] = useSearchParams();
  // Capture once, then scrub token/email from the URL (analytics /
  // referrer / screenshot leak) without losing them for the submit.
  const [token] = useState(() => searchParams.get('token'));
  const [email] = useState(() => searchParams.get('email'));
  useEffect(() => { scrubSensitiveQueryParams(); }, []);
  const navigate = useNavigate();
  const { resetPassword } = useAuthContext();

  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [touched, setTouched] = useState({});
  const [showPassword, setShowPassword] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [validating, setValidating] = useState(Boolean(token));
  // Gate the submit on the same checks handleSubmit runs. (A known-
  // invalid link still allows a retry submit: the server re-enforces
  // the token, and Request new link is offered alongside.)
  const formValid = password.length >= 8 && password.length <= 72
    && passwordConfirm === password;

  const passwordRef = useRef(null);
  const passwordConfirmRef = useRef(null);

  // Inline errors on blur, revalidated on change once touched (or an
  // error is showing); empty-on-blur stays quiet. The submit itself
  // stays gated off until the form is valid.
  const passwordErrorFor = (value) => {
    if (!value) return undefined;
    if (value.length < 8) return 'Password must be at least 8 characters.';
    if (value.length > 72) return 'Password must be at most 72 characters.';
    return undefined;
  };
  const confirmErrorFor = (pw, confirm) => (confirm && pw !== confirm
    ? 'Passwords do not match.' : undefined);
  const validateAttempt = () => {
    const errors = {};
    if (password.length < 8) errors.password = 'Password must be at least 8 characters.';
    else if (password.length > 72) errors.password = 'Password must be at most 72 characters.';
    else if (password !== passwordConfirm) errors.passwordConfirm = 'Passwords do not match.';
    return errors;
  };
  // A disabled submit fires no click of its own, so the wrapper around
  // it catches the attempt and surfaces the error + focus instead.
  const handleGatedSubmitAttempt = () => {
    if (loading || formValid) return;
    const errors = validateAttempt();
    setTouched({ password: true, passwordConfirm: true });
    setFieldErrors(errors);
    (errors.password ? passwordRef : passwordConfirmRef).current?.focus();
  };

  // PRD step 190: validate the link on mount so an expired token is
  // reported before the user types a new password.
  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    api
      .post('/auth/reset-password/validate', { token })
      .then((res) => {
        if (!cancelled && res?.data?.valid === false) {
          setLinkInvalid(true);
          setError('This link has expired or is invalid');
        }
      })
      .catch(() => {
        // Validation is best-effort; submit still enforces the token.
      })
      .finally(() => {
        if (!cancelled) setValidating(false);
      });
    return () => { cancelled = true; };
  }, [token]);

  const handleSubmit = async (e) => {
    e.preventDefault();

    const errors = validateAttempt();
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      (errors.password ? passwordRef : passwordConfirmRef).current?.focus();
      return;
    }

    setLoading(true);
    setError('');
    setNetworkError(false);

    try {
      // Token was pre-validated on mount; submit enforces it again.
      await resetPassword(token, email, password);
      setPassword(''); setPasswordConfirm(''); // PRD 278
      setSuccess(true);
      navigate('/login', { state: { message: 'Password reset successfully', messageType: 'success' } });
    } catch (err) {
      const status = err.response?.status;
      if (!err.response) {
        setNetworkError(true);
        showToast('Network error', 'Please check your connection and try again.', 'error');
      } else if (status === 400) {
        setLinkInvalid(true);
        setError('This link has expired or is invalid');
      } else if (status === 429) {
        setError('Too many requests. Please try again later.');
      } else if (status === 422) {
        const errors2 = err.response?.data?.errors ?? {};
        setFieldErrors({ password: errors2.newPassword?.[0] || errors2.password?.[0] });
        if (!errors2.newPassword && !errors2.password) {
          setError(friendlyErrorMessage(err, 'Please check your details and try again.'));
        }
      } else {
        setError(friendlyErrorMessage(err, 'Failed to reset password. Please try again.'));
      }
    } finally {
      setLoading(false);
    }
  };

  // Missing token — show error state
  if (!token) {
    return (
      <div className="auth-page">
        <div className="auth-page__orb auth-page__orb--indigo" aria-hidden="true" />
        <div className="auth-page__orb auth-page__orb--violet" aria-hidden="true" />

        <section className="auth-page__content">
          <div className="auth-page__brand-row">
            <Link to="/" className="auth-page__brand" aria-label="EventIQ home">
              <BrandLogo />
            </Link>
          </div>

          <div className="auth-page__card">
            <div className="auth-page__intro">
              <h1>Invalid Link</h1>
              <p>This password reset link is invalid or has expired. Please request a new reset link.</p>
            </div>

            <button
              type="button"
              className="auth-page__submit"
              onClick={() => navigate('/forgot-password')}
            >
              Request new link
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-page__orb auth-page__orb--indigo" aria-hidden="true" />
      <div className="auth-page__orb auth-page__orb--violet" aria-hidden="true" />

      <section className="auth-page__content">
        <div className="auth-page__brand-row">
          <Link to="/" className="auth-page__brand" aria-label="EventIQ home">
            <BrandLogo />
          </Link>
          <span className="auth-page__secure-badge">Password Reset</span>
        </div>

        <div className="auth-page__card">
          <div className="auth-page__intro">
            <p>Create New Password</p>
            <h1>Reset password</h1>
            <p>Enter your new password below.</p>
          </div>

          {validating && (
            <div className="auth-page__alert" role="status">
              Validating reset link...
            </div>
          )}

          {error && (
            <div className="auth-page__alert auth-page__alert--error" role="alert">
              {error}
            </div>
          )}

          {success ? (
            <div className="auth-page__success" role="status">
              <div className="auth-page__alert auth-page__alert--success">
                Your password has been reset successfully.
              </div>
              <button
                type="button"
                className="auth-page__submit"
                onClick={() => navigate('/login')}
              >
                Continue to Login
              </button>
            </div>
          ) : (
            <form noValidate onSubmit={handleSubmit} className="auth-page__form" aria-busy={loading}>
              <ul className="auth-page__requirements">
                <li>Minimum 8 characters</li>
                <li>Use a mix of letters, numbers, and symbols for a stronger password</li>
              </ul>
              <div className="auth-page__field">
                <label htmlFor="reset-password">New Password</label>
                <input
                  ref={passwordRef}
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setFieldErrors((prev) => ({
                      ...prev,
                      password: touched.password || prev.password
                        ? passwordErrorFor(e.target.value) : prev.password,
                      passwordConfirm: touched.passwordConfirm || prev.passwordConfirm
                        ? confirmErrorFor(e.target.value, passwordConfirm) : prev.passwordConfirm,
                    }));
                  }}
                  onBlur={() => {
                    setTouched((prev) => ({ ...prev, password: true }));
                    setFieldErrors((prev) => ({ ...prev, password: passwordErrorFor(password) }));
                  }}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'reset-password-error' : undefined}
                  className="auth-page__input"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Enter new password"
                  disabled={loading}
                />
                <button type="button" onClick={() => setShowPassword((v) => !v)} disabled={loading}
                  aria-label={showPassword ? 'Hide new password' : 'Show new password'} aria-pressed={showPassword}
                  className="auth-page__text-link">{showPassword ? 'Hide' : 'Show'}</button>
                <PasswordStrengthMeter password={password} />
                {fieldErrors.password && <p id="reset-password-error" role="alert" className="auth-page__alert auth-page__alert--error">{fieldErrors.password}</p>}
              </div>

              <div className="auth-page__field">
                <label htmlFor="reset-password-confirm">Confirm New Password</label>
                <input
                  ref={passwordConfirmRef}
                  id="reset-password-confirm"
                  type={showPasswordConfirm ? 'text' : 'password'}
                  value={passwordConfirm}
                  onChange={(e) => {
                    setPasswordConfirm(e.target.value);
                    if (touched.passwordConfirm || fieldErrors.passwordConfirm) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        passwordConfirm: confirmErrorFor(password, e.target.value),
                      }));
                    }
                  }}
                  onBlur={() => {
                    setTouched((prev) => ({ ...prev, passwordConfirm: true }));
                    setFieldErrors((prev) => ({
                      ...prev,
                      passwordConfirm: confirmErrorFor(password, passwordConfirm),
                    }));
                  }}
                  aria-invalid={Boolean(fieldErrors.passwordConfirm)}
                  aria-describedby={fieldErrors.passwordConfirm ? 'reset-password-confirm-error' : undefined}
                  className="auth-page__input"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Confirm new password"
                  disabled={loading}
                />
                <button type="button" onClick={() => setShowPasswordConfirm((v) => !v)} disabled={loading}
                  aria-label={showPasswordConfirm ? 'Hide confirm password' : 'Show confirm password'} aria-pressed={showPasswordConfirm}
                  className="auth-page__text-link">{showPasswordConfirm ? 'Hide' : 'Show'}</button>
                {fieldErrors.passwordConfirm && <p id="reset-password-confirm-error" role="alert" className="auth-page__alert auth-page__alert--error">{fieldErrors.passwordConfirm}</p>}
              </div>

              {linkInvalid && (
                <button type="button" className="auth-page__submit" onClick={() => navigate('/forgot-password')}>
                  Request new link
                </button>
              )}
              {networkError && (
                <div role="alert" className="auth-page__alert auth-page__alert--error">
                  Network error. Please check your connection.{' '}
                  <button type="submit" className="auth-page__text-link" disabled={loading || !formValid}>Retry</button>{' '}
                  <button type="button" className="auth-page__text-link" onClick={() => setNetworkError(false)}>Dismiss</button>
                </div>
              )}

              {/* Wrapper catches clicks on the gated (disabled) submit
                  so an invalid attempt shows the inline error. */}
              <div onClick={handleGatedSubmitAttempt}>
                <button
                  type="submit"
                  disabled={loading || !formValid}
                  className="auth-page__submit"
                >
                  {loading ? (
                    <>
                      <span className="auth-page__spinner" aria-hidden="true" />
                      Resetting...
                    </>
                  ) : (
                    'Reset Password'
                  )}
                </button>
              </div>
            </form>
          )}

          <div className="auth-page__footer-link">
            Remember your password?{' '}
            <button
              type="button"
              className="auth-page__text-link"
              onClick={() => navigate('/login')}
            >
              Back to Login
            </button>
          </div>
        </div>

        <p className="auth-page__security-note">
          Your account is protected with secure authentication.
        </p>
      </section>
    </div>
  );
};

export default ResetPasswordPage;
