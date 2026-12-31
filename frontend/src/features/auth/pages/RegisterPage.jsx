import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import { showToast, clearToasts } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import BrandLogo from '../../common/components/BrandLogo';
import PasswordStrengthMeter from '../components/PasswordStrengthMeter';
import './RegisterPage.css';

const RegisterPage = () => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [intent, setIntent] = useState('attendee');
  const [captchaToken, setCaptchaToken] = useState('');
  const formRef = useRef(null);
  const captchaRef = useRef(null);
  const captchaWidgetIdRef = useRef(null);
  const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  const navigate = useNavigate();
  const location = useLocation();
  const { register } = useAuthContext();
  // Where to land after the post-registration login (e.g. checkout or
  // /organizer/events/create when registration started from a gated flow).
  const returnFrom = location.state?.from;

  // Clear stale toasts when entering the registration page
  useEffect(() => {
    clearToasts();
  }, []);

  // Explicit Turnstile render: auto-render only runs on script load,
  // so SPA navigation from login (script already loaded) left a blank
  // widget and blocked registration forever.
  useEffect(() => {
    if (!turnstileSiteKey) return undefined;
    let interval;
    const renderWidget = () => {
      if (window.turnstile && captchaRef.current && captchaWidgetIdRef.current === null) {
        try {
          captchaWidgetIdRef.current = window.turnstile.render(captchaRef.current, {
            sitekey: turnstileSiteKey,
            callback: (token) => setCaptchaToken(token),
            'expired-callback': () => setCaptchaToken(''),
            'error-callback': () => setCaptchaToken(''),
          });
        } catch { /* already rendered */ }
      }
    };
    if (window.turnstile) {
      renderWidget();
    } else if (document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) {
      interval = setInterval(() => {
        if (window.turnstile) { clearInterval(interval); renderWidget(); }
      }, 200);
    } else {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
      script.async = true;
      script.defer = true;
      script.onload = renderWidget;
      document.head.appendChild(script);
    }
    return () => {
      if (interval) clearInterval(interval);
      if (window.turnstile && captchaWidgetIdRef.current !== null) {
        try { window.turnstile.remove(captchaWidgetIdRef.current); } catch { /* ignore */ }
        captchaWidgetIdRef.current = null;
      }
    };
  }, [turnstileSiteKey]);

  // Gate the submit on the same checks handleSubmit runs.
  const formValid = name.trim().length >= 2
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    && password.length >= 8 && password.length <= 72
    && passwordConfirm === password
    && termsAccepted
    && (!turnstileSiteKey || Boolean(captchaToken));

  const clearFieldError = (field) =>
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));

  const handleSubmit = async (e) => {
    e.preventDefault();

    const errors = {};
    if (name.trim().length < 2) errors.name = 'Please enter your full name (at least 2 characters).';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'Enter a valid email address.';
    if (password.length < 8) errors.password = 'Password must be at least 8 characters.';
    else if (password.length > 72) errors.password = 'Password must be at most 72 characters.';
    else if (password !== passwordConfirm) errors.passwordConfirm = 'Passwords do not match.';
    if (!termsAccepted) errors.terms = 'Please accept the Terms & Conditions.';
    if (turnstileSiteKey && !captchaToken) errors.captcha = 'Please complete the verification.';
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      // Move focus to the first invalid field for keyboard/SR users.
      const first = ['name', 'email', 'password', 'passwordConfirm'].find((f) => errors[f]);
      if (first) formRef.current?.querySelector(`[name="${first}"]`)?.focus();
      return;
    }

    setLoading(true);
    setError('');

    try {
      const res = await register(email.trim(), password, name.trim(), passwordConfirm, {
        termsAccepted,
        captchaToken: captchaToken || undefined,
      });
      setPassword(''); setPasswordConfirm(''); // PRD 278
      // Backend returns generic message to avoid enumeration — same whether
      // email was new or already existed
      const msg = res?.message || 'If this email is not already registered, an account has been created. You can now sign in.';
      // Host intent: after sign-in land on become-organizer (account is
      // created as attendee; organizer is granted there, Tier 0).
      const from = returnFrom || (intent === 'organizer' ? { pathname: '/dashboard/become-organizer' } : null);
      navigate('/login', {
        state: { message: msg, messageType: 'success', ...(from ? { from } : {}) },
      });
    } catch (err) {
      // Distinct handling for network vs validation vs rate-limit vs CSRF.
      // Axios network errors have no response (e.g., CORS block, backend down,
      // wrong VITE_API_BASE_URL). err.message is often bare "Network Error".
      const status = err.response?.status;
      if (!err.response) {
        const friendly = 'Network error. Please check your connection and try again.';
        setError(friendly);
        showToast('Network error', friendly, 'error');
      } else if (status === 419) {
        const msg = 'Security token expired. Please refresh the page and try again.';
        setError(msg);
        showToast('Session expired', msg, 'warning');
      } else if (status === 429) {
        const msg = 'Too many registration attempts. Please try again later.';
        setError(msg);
        showToast('Too many attempts', msg, 'warning');
      } else if (status === 422) {
        // Validation errors map to fields. (No 409/email-exists state:
        // register returns a generic 200 to prevent enumeration.)
        const errors = err.response?.data?.errors ?? {};
        setFieldErrors({
          name: errors.name?.[0],
          email: errors.email?.[0],
          password: errors.password?.[0],
          terms: errors.terms_accepted?.[0],
          captcha: errors.captcha_token?.[0],
        });
        if (errors.captcha_token) {
          setCaptchaToken('');
          if (window.turnstile && captchaWidgetIdRef.current !== null) {
            try { window.turnstile.reset(captchaWidgetIdRef.current); } catch { /* ignore */ }
          }
        }
        if (!errors.name && !errors.email && !errors.password && !errors.terms_accepted && !errors.captcha_token) {
          setError(friendlyErrorMessage(err, 'Please check your details and try again.'));
        }
      } else {
        setError(friendlyErrorMessage(err, 'Failed to create account. Please try again.'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="register-page">
      <div aria-hidden="true" className="register-page__orb register-page__orb--indigo" />
      <div aria-hidden="true" className="register-page__orb register-page__orb--violet" />

      <section className="register-page__content">
        <div className="register-page__brand-row">
          <Link to="/" className="register-page__brand" aria-label="EventIQ home">
            <BrandLogo />
          </Link>
          <span className="register-page__secure-badge">
            Create account
          </span>
        </div>

        <div className="register-page__card">
          <div className="register-page__intro">
            <p>Join EventIQ</p>
            <h1>Create your account</h1>
            <p>Find events and manage your tickets, or host and run your own events.</p>
          </div>

          <form ref={formRef} onSubmit={handleSubmit} className="register-page__form" aria-busy={loading} noValidate>
            <fieldset className="register-page__intent">
              <legend>I want to</legend>
              <label className={intent === 'attendee' ? 'is-selected' : ''}>
                <input type="radio" name="intent" value="attendee" checked={intent === 'attendee'} onChange={() => setIntent('attendee')} disabled={loading} />
                Buy tickets
              </label>
              <label className={intent === 'organizer' ? 'is-selected' : ''}>
                <input type="radio" name="intent" value="organizer" checked={intent === 'organizer'} onChange={() => setIntent('organizer')} disabled={loading} />
                Host events
              </label>
            </fieldset>

            <div className="register-page__field">
              <label htmlFor="register-name">
                Full Name
              </label>
              <input
                id="register-name"
                name="name"
                type="text"
                value={name}
                onChange={(e) => { setName(e.target.value); clearFieldError('name'); }}
                onBlur={() => setFieldErrors((prev) => ({ ...prev, name: name.trim().length >= 2 ? undefined : 'Please enter your full name (at least 2 characters).' }))}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? 'register-name-error' : undefined}
                disabled={loading}
                className="register-page__input"
                required
                maxLength={255}
                autoComplete="name"
                placeholder="Jane Doe"
              />
              {fieldErrors.name && <p id="register-name-error" role="alert" className="register-page__error">{fieldErrors.name}</p>}
            </div>

            <div className="register-page__field">
              <label htmlFor="register-email">
                Email address
              </label>
              <input
                id="register-email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => { setEmail(e.target.value); clearFieldError('email'); }}
                onBlur={() => setFieldErrors((prev) => ({ ...prev, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.' }))}
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
                disabled={loading}
                className="register-page__input"
                required
                maxLength={255}
                inputMode="email"
                spellCheck={false}
                autoComplete="email"
                placeholder="you@example.com"
              />
              {fieldErrors.email && <p id="register-email-error" role="alert" className="register-page__error">{fieldErrors.email}</p>}
            </div>

            <div className="register-page__field">
              <div className="register-page__field-header">
                <label htmlFor="register-password">
                  Password
                </label>
              </div>
              <div className="register-page__password-field">
                <input
                  id="register-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); clearFieldError('password'); }}
                  onBlur={() => setFieldErrors((prev) => ({ ...prev, password: password.length < 8 ? 'Password must be at least 8 characters.' : password.length > 72 ? 'Password must be at most 72 characters.' : undefined }))}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'register-password-error' : 'register-password-hint'}
                  disabled={loading}
                  className="register-page__input"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  placeholder="Create a password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  disabled={loading}
                  className="register-page__password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>

            <PasswordStrengthMeter password={password} />
            <p id="register-password-hint" className="register-page__hint">8–72 characters.</p>
            {fieldErrors.password && <p id="register-password-error" role="alert" className="register-page__error">{fieldErrors.password}</p>}

            <div className="register-page__field">
              <div className="register-page__field-header">
                <label htmlFor="register-password-confirm">
                  Confirm Password
                </label>
              </div>
              <div className="register-page__password-field">
                <input
                  id="register-password-confirm"
                  name="passwordConfirm"
                  type={showPasswordConfirm ? 'text' : 'password'}
                  value={passwordConfirm}
                  onChange={(e) => { setPasswordConfirm(e.target.value); clearFieldError('passwordConfirm'); }}
                  onBlur={() => setFieldErrors((prev) => ({ ...prev, passwordConfirm: password === passwordConfirm ? undefined : 'Passwords do not match.' }))}
                  aria-invalid={Boolean(fieldErrors.passwordConfirm)}
                  aria-describedby={fieldErrors.passwordConfirm ? 'register-password-confirm-error' : undefined}
                  disabled={loading}
                  className="register-page__input"
                  required
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  placeholder="Repeat your password"
                />
                <button
                  type="button"
                  onClick={() => setShowPasswordConfirm((visible) => !visible)}
                  disabled={loading}
                  className="register-page__password-toggle"
                  aria-label={showPasswordConfirm ? 'Hide confirm password' : 'Show confirm password'}
                  aria-pressed={showPasswordConfirm}
                >
                  {showPasswordConfirm ? 'Hide' : 'Show'}
                </button>
              </div>
              {fieldErrors.passwordConfirm && <p id="register-password-confirm-error" role="alert" className="register-page__error">{fieldErrors.passwordConfirm}</p>}
            </div>

            <label className="register-page__terms">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => { setTermsAccepted(e.target.checked); clearFieldError('terms'); }}
                disabled={loading}
                aria-invalid={Boolean(fieldErrors.terms)}
                aria-describedby={fieldErrors.terms ? 'register-terms-error' : undefined}
              />{' '}
              <span>I agree to the <Link to="/terms" target="_blank" rel="noopener noreferrer" className="register-page__text-link">Terms &amp; Conditions</Link> (opens in a new tab)</span>
            </label>
            {fieldErrors.terms && <p id="register-terms-error" role="alert" className="register-page__error">{fieldErrors.terms}</p>}

            {turnstileSiteKey && (
              <div className="register-page__captcha">
                <div ref={captchaRef} />
                {fieldErrors.captcha && <p role="alert" className="register-page__error">{fieldErrors.captcha}</p>}
              </div>
            )}
            {!turnstileSiteKey && fieldErrors.captcha && (
              <p role="alert" className="register-page__error">{fieldErrors.captcha}</p>
            )}

            {error && (
              <p id="register-error" role="alert" className="register-page__error">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading || !formValid}
              className="register-page__submit"
            >
              {loading && <span aria-hidden="true" className="register-page__spinner" />}
              {loading ? 'Creating account...' : 'Create Account'}
            </button>
          </form>

          <div className="register-page__signin">
            Already have an account?{' '}
            <Link
              to="/login"
              state={returnFrom ? { from: returnFrom } : undefined}
              className="register-page__text-link"
            >
              Sign in
            </Link>
          </div>
        </div>

        <p className="register-page__security-note">
          Your account is protected with secure authentication.
        </p>
      </section>
    </div>
  );
};

export default RegisterPage;
