import React, { useEffect, useState } from 'react';
/**
 * PRD 179 test-email modal. onSend(email) must return a promise that
 * resolves only on backend success; error stays in-modal with retry,
 * success shows confirmation then closes. No fake success.
 */
const TestEmailModal = ({ isOpen, onClose, onSend, templateName, defaultEmail = '', isLoading = false }) => {
  const [email, setEmail] = useState(defaultEmail);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  useEffect(() => { if (isOpen) { setEmail(defaultEmail || ''); setError(''); setSent(false); } }, [isOpen, defaultEmail]);
  if (!isOpen) return null;
  const submit = async (e) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Please enter a valid email address'); return; }
    setError('');
    try {
      await onSend(email.trim());
      setSent(true);
      setTimeout(onClose, 1200);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to send test email. Please try again.');
    }
  };
  return (<div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Send test email">
    <div className="absolute inset-0 bg-black/50" onClick={onClose} />
    <div className="relative mx-4 w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
      <h3 className="font-semibold text-slate-900">Send Test Email</h3>
      <p className="mb-4 text-sm text-slate-500">Verify how “{templateName}” renders in a real inbox.</p>
      {sent ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm font-medium text-emerald-800">Test email sent to {email}.</p> : (
      <form onSubmit={submit}>
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="test-email-recipient">Recipient email address</label>
        <input id="test-email-recipient" type="email" value={email} autoFocus placeholder="test@example.com"
          onChange={(e) => { setEmail(e.target.value); setError(''); }}
          className={`min-h-[44px] w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 ${error ? 'border-red-300' : 'border-slate-200'}`} />
        {error && <div role="alert" className="mt-2 text-sm text-red-700"><p>{error}</p></div>}
        <div className="mt-4 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="min-h-[44px] rounded-lg px-4 text-sm font-medium text-slate-700 hover:bg-slate-100">Cancel</button>
          <button type="submit" disabled={isLoading} aria-busy={isLoading} className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
            {isLoading ? 'Sending…' : error ? 'Retry Send Test Email' : 'Send Test Email'}
          </button>
        </div>
      </form>)}
    </div></div>);
};
export default TestEmailModal;
