import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../context/AuthContext';
import { showToast, clearToasts } from '../../../lib/api';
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

  const handleSubmit = async (e) => {
    e.preventDefault();

    const errors = {};
    if (!name.trim()) errors.name = 'Please enter your full name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'Enter a valid email address.';
    if (password.length < 8) errors.password = 'Password must be at least 8 characters.';
    else if (password !== passwordConfirm) errors.passwordConfirm = 'Passwords do not match.';
    if (!termsAccepted) errors.terms = 'Please accept the Terms & Conditions.';
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;

    setLoading(true);
    setError('');

    try {
      const res = await register(email, password, name, passwordConfirm);
      setPassword(''); setPasswordConfirm(''); // PRD 278
      // Backend returns generic message to avoid enumeration — same whether
      // email was new or already existed
      const msg = res?.message || 'If this email is not already registered, an account has been created. You can now sign in.';
      navigate('/login', {
        state: { message: msg, messageType: 'success', ...(returnFrom ? { from: returnFrom } : {}) },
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
        const msg = err.response?.data?.message || 'Too many attempts. Please wait a moment and try again.';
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
        });
        if (!errors.name && !errors.email && !errors.password) {
          setError(err.response?.data?.message || 'Please check your details and try again.');
        }
      } else {
        setError(
          err.response?.data?.message ||
          err.response?.data?.errors?.email?.[0] ||
          err.message ||
          'Failed to create account.'
        );
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="register-page">
      <div aria-hidden="true" className="register-page__orb register-page__orb--coral" />
      <div aria-hidden="true" className="register-page__orb register-page__orb--teal" />

      <section className="register-page__content">
        <div className="register-page__brand-row">
          <Link to="/" className="register-page__brand" aria-label="eventIQ home">
            <BrandLogo />
          </Link>
          <span className="register-page__secure-badge">
            Create account
          </span>
        </div>

        <div className="register-page__card">
          <div className="register-page__intro">
            <p>Join Eventiq</p>
            <h1>Create your account</h1>
            <p>Start creating and managing amazing events.</p>
          </div>

          <form onSubmit={handleSubmit} className="register-page__form" aria-busy={loading}>
            <div className="register-page__field">
              <label htmlFor="register-name">
                Full Name
              </label>
              <input
                id="register-name"
                name="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => setFieldErrors((prev) => ({ ...prev, name: name.trim() ? undefined : 'Please enter your full name.' }))}
                aria-invalid={Boolean(fieldErrors.name)}
                disabled={loading}
                className="register-page__input"
                required
                autoComplete="name"
                placeholder="Jane Doe"
              />
              {fieldErrors.name && <p role="alert" className="register-page__error">{fieldErrors.name}</p>}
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
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => setFieldErrors((prev) => ({ ...prev, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? undefined : 'Enter a valid email address.' }))}
                aria-invalid={Boolean(fieldErrors.email)}
                disabled={loading}
                className="register-page__input"
                required
                autoComplete="email"
                placeholder="you@example.com"
              />
              {fieldErrors.email && <p role="alert" className="register-page__error">{fieldErrors.email}</p>}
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
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={() => setFieldErrors((prev) => ({ ...prev, password: password.length >= 8 ? undefined : 'Password must be at least 8 characters.' }))}
                  aria-invalid={Boolean(fieldErrors.password)}
                  disabled={loading}
                  className="register-page__input"
                  required
                  minLength={8}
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
            {fieldErrors.password && <p role="alert" className="register-page__error">{fieldErrors.password}</p>}

            {password.length >= 8 && (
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
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                  onBlur={() => setFieldErrors((prev) => ({ ...prev, passwordConfirm: password === passwordConfirm ? undefined : 'Passwords do not match.' }))}
                  aria-invalid={Boolean(fieldErrors.passwordConfirm)}
                  disabled={loading}
                  className="register-page__input"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Repeat your password"
                />
                <button
                  type="button"
                  onClick={() => setShowPasswordConfirm((visible) => !visible)}
                  disabled={loading}
                  className="register-page__password-toggle"
                  aria-label={showPasswordConfirm ? 'Hide password' : 'Show password'}
                  aria-pressed={showPasswordConfirm}
                >
                  {showPasswordConfirm ? 'Hide' : 'Show'}
                </button>
              </div>
              {fieldErrors.passwordConfirm && <p role="alert" className="register-page__error">{fieldErrors.passwordConfirm}</p>}
            </div>
            )}

            <label className="register-page__terms">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                disabled={loading}
                aria-invalid={Boolean(fieldErrors.terms)}
              />{' '}
              I agree to the <Link to="/terms" className="register-page__text-link">Terms &amp; Conditions</Link>
            </label>
            {fieldErrors.terms && <p role="alert" className="register-page__error">{fieldErrors.terms}</p>}

            {error && (
              <p id="register-error" role="alert" className="register-page__error">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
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
