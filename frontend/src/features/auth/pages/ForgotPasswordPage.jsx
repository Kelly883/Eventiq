import React, { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import BrandLogo from '../../common/components/BrandLogo';
import { showToast } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import './AuthPage.css';

const ForgotPasswordPage = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [emailError, setEmailError] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const navigate = useNavigate();
  const emailRef = useRef(null);
  const { forgotPassword } = useAuthContext();
  const formValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  // Blur-empty stays quiet; once touched (or an error is showing),
  // revalidate on change so the inline error tracks the input while
  // the submit stays gated off until the email is valid.
  const emailErrorFor = (value) => (!value.trim()
    || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
    ? '' : 'Enter a valid email address.');
  // A disabled submit fires no click of its own, so the wrapper around
  // it catches the attempt and surfaces the error + focus instead.
  const handleGatedSubmitAttempt = () => {
    if (loading || formValid) return;
    setEmailTouched(true);
    setEmailError(email.trim() ? emailErrorFor(email) : 'Enter a valid email address.');
    emailRef.current?.focus();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailError('Enter a valid email address.');
      emailRef.current?.focus();
      return;
    }
    setEmailError('');
    setLoading(true);
    setError('');
    setNetworkError(false);

    try {
      // Backend always returns the same generic success whether or not
      // the email exists (anti-enumeration) — mirror that here.
      await forgotPassword(email.trim());
      setSubmitted(true);
    } catch (err) {
      const status = err.response?.status;
      if (!err.response) {
        setNetworkError(true);
        showToast('Network error', 'Please check your connection and try again.', 'error');
      } else if (status === 429) {
        setError('Too many requests. Please try again later.');
      } else if (status === 422) {
        setEmailError(err.response?.data?.errors?.email?.[0] || 'Enter a valid email address.');
      } else {
        setError(friendlyErrorMessage(err, 'Failed to send reset email. Please try again.'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-page__orb auth-page__orb--indigo" aria-hidden="true" />
      <div className="auth-page__orb auth-page__orb--violet" aria-hidden="true" />

      <section className="auth-page__content">
        <div className="auth-page__brand-row">
          <Link to="/" className="auth-page__brand" aria-label="EventIQ home">
            <BrandLogo />
          </Link>
          <span className="auth-page__secure-badge">Password Recovery</span>
        </div>

        <div className="auth-page__card">
          <div className="auth-page__intro">
            <p>Account Recovery</p>
            <h1>Forgot password</h1>
            <p>Enter your email address and we'll send you a link to reset your password.</p>
          </div>

          {error && (
            <div className="auth-page__alert auth-page__alert--error" role="alert">
              {error}
            </div>
          )}

          {submitted ? (
            <div className="auth-page__success" role="status">
              <div className="auth-page__success-icon" aria-hidden="true">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <path d="m3 7 9 6 9-6" />
                </svg>
              </div>
              <h2 style={{ textAlign: 'center' }}>Check your email</h2>
              <div className="auth-page__alert auth-page__alert--success">
                If an account exists for <strong>{email.trim()}</strong>, password reset instructions
                have been sent. Check your inbox and spam folder — the link expires in 1 hour.
              </div>
              <button
                type="button"
                className="auth-page__submit"
                onClick={() => navigate('/login')}
              >
                Back to Sign In
              </button>
            </div>
          ) : (
            <form noValidate onSubmit={handleSubmit} className="auth-page__form" aria-busy={loading}>
              <div className="auth-page__field">
                <label htmlFor="forgot-email">Email Address</label>
                <input
                  ref={emailRef}
                  id="forgot-email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailTouched || emailError) setEmailError(emailErrorFor(e.target.value));
                  }}
                  onBlur={() => { setEmailTouched(true); setEmailError(emailErrorFor(email)); }}
                  aria-invalid={Boolean(emailError)}
                  aria-describedby={emailError ? 'forgot-email-error' : undefined}
                  className="auth-page__input"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  disabled={loading}
                />
                {emailError && <p id="forgot-email-error" role="alert" className="auth-page__alert auth-page__alert--error">{emailError}</p>}
              </div>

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
                      Sending...
                    </>
                  ) : (
                    'Send Reset Link'
                  )}
                </button>
              </div>
            </form>
          )}

          {!submitted && (
            <div className="auth-page__footer-link">
              Remember your password?{' '}
              <button
                type="button"
                className="auth-page__text-link"
                onClick={() => navigate('/login')}
              >
                Back to Sign In
              </button>
            </div>
          )}
        </div>

        <p className="auth-page__security-note">
          Your account is protected with secure authentication.
        </p>
      </section>
    </div>
  );
};

export default ForgotPasswordPage;
