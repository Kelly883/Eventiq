const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const validateEmail = (email) =>
  typeof email === 'string' && EMAIL_RE.test(email.trim());

/**
 * Mirrors backend password policy (min 8; see PASSWORD_REQUIREMENTS):
 * uppercase, lowercase, number and special character required.
 */
export const validatePassword = (password) => {
  const errors = [];
  if (typeof password !== 'string' || password.length < 8) {
    errors.push('Password must be at least 8 characters.');
  }
  if (typeof password === 'string') {
    if (!/[a-z]/.test(password)) errors.push('Password must include a lowercase letter.');
    if (!/[A-Z]/.test(password)) errors.push('Password must include an uppercase letter.');
    if (!/\d/.test(password)) errors.push('Password must include a number.');
    if (!/[^a-zA-Z0-9]/.test(password)) errors.push('Password must include a special character.');
  }
  return { isValid: errors.length === 0, errors };
};
