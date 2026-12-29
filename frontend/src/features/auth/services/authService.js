import { api, refreshCsrf } from '../../../lib/api';

/**
 * Auth API calls (PRD step 1 structure). Transport only: session/token
 * state lives in AuthContext, which remains the caller for login/logout
 * side effects. All calls go through the shared axios instance so the
 * Authorization interceptor and 401 handling apply.
 */
export const authService = {
  async login(email, password, rememberMe = false, captchaToken = null, twoFactorCode = null) {
    await refreshCsrf();
    const payload = { email, password, remember_me: rememberMe };
    if (captchaToken) payload.captcha_token = captchaToken;
    // Admin 2FA: only sent on the resubmit after a 428
    // { two_factor_required: true } challenge.
    if (twoFactorCode) payload.two_factor_code = twoFactorCode;
    const res = await api.post('/auth/login', payload);
    return res.data;
  },

  // Admin two-factor (TOTP). Bearer token is attached by the shared api
  // interceptor; these endpoints are admin-only server-side.
  // setup -> { secret, otpauth_uri }; confirm -> { recovery_codes[] }.
  // Setup/confirm require password re-authentication server-side:
  // a stolen session alone must not enrol an attacker's factor.
  async setupTwoFactor(password) {
    const res = await api.post('/auth/2fa/setup', { password });
    return res.data;
  },

  async confirmTwoFactor(password, code) {
    const res = await api.post('/auth/2fa/confirm', { password, code });
    return res.data;
  },

  async disableTwoFactor(password, code) {
    const res = await api.post('/auth/2fa/disable', { password, code });
    return res.data;
  },

  async register(email, password, name, passwordConfirmation = null, options = {}) {
    await refreshCsrf();
    const res = await api.post('/auth/register', {
      email,
      password,
      password_confirmation: passwordConfirmation ?? password,
      name,
      terms_accepted: options.termsAccepted === true,
      ...(options.captchaToken ? { captcha_token: options.captchaToken } : {}),
    });
    return res.data;
  },

  async forgotPassword(email) {
    const res = await api.post('/auth/forgot-password', { email });
    return res.data;
  },

  async resetPassword(token, password) {
    await refreshCsrf();
    const res = await api.post('/auth/reset-password', {
      token,
      newPassword: password,
    });
    return res.data;
  },

  async logout() {
    const res = await api.post('/auth/logout');
    return res.data;
  },

  async me() {
    const res = await api.get('/auth/me');
    return res.data;
  },
};

export default authService;
