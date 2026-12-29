import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { extractErrorMessage, verifyEmailChange } from '../services/accountApi';
import { scrubSensitiveQueryParams } from '../../../lib/scrubSensitiveQueryParams';

/**
 * Landing page for the email-change verification link (?token=…).
 * The account page handles the same token when the link points there;
 * this route covers links that point at a dedicated verify URL.
 */
const EmailVerifyPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const [token] = useState(() => searchParams.get('token'));
  useEffect(() => { scrubSensitiveQueryParams(); }, []);
  const [state, setState] = useState<'working' | 'done' | 'error'>(
    token ? 'working' : 'error',
  );
  const [message, setMessage] = useState<string>(
    token ? 'Verifying your new email address…' : 'This verification link is missing its token.',
  );
  const attempted = useRef(false);

  useEffect(() => {
    if (!token || attempted.current) return;
    attempted.current = true;
    verifyEmailChange(token)
      .then(() => {
        setState('done');
        setMessage('Your email address has been verified and updated.');
      })
      .catch((error) => {
        setState('error');
        setMessage(
          extractErrorMessage(
            error,
            'This verification link is invalid or has expired. Sign in and request a new email change.',
          ),
        );
      });
  }, [token]);

  return (
    <div className="mx-auto max-w-md p-6 md:p-10">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
        <h1 className="text-xl font-bold text-slate-900">Verify email address</h1>
        <p
          role={state === 'error' ? 'alert' : 'status'}
          className={`mt-3 text-sm ${state === 'error' ? 'text-red-700' : 'text-slate-600'}`}
        >
          {message}
        </p>
        {state !== 'working' && (
          <Link
            to="/settings/account"
            className="mt-4 inline-block px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
          >
            Go to your account
          </Link>
        )}
      </div>
    </div>
  );
};

export default EmailVerifyPage;
