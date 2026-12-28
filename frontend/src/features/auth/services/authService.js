import { api, refreshCsrf } from '../../../lib/api';

/**
 * Auth API calls (PRD step 1 structure). Transport only: session/token
 * state lives in AuthContext, which remains the caller for login/logout
 * side effects. All calls go through the shared axios instance so the
 * Authorization interceptor and 401 handling apply.
 */
export const authService = {
  async login(email, password, rememberMe = false, captchaToken = null) {
    await refreshCsrf();
    const payload = { email, password, remember_me: rememberMe };
    if (captchaToken) payload.captcha_token = captchaToken;
    const res = await api.post('/auth/login', payload);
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
