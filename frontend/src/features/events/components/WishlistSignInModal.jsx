import React, { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * PRD 301: sign-in modal for a wishlist click by a guest or an expired
 * session. The intended wishlist action is persisted by the caller
 * (pendingWishlist) before opening this; "Sign in" goes to /login with
 * the current page as the return target, and the page retries the
 * wishlist add automatically once the user is back signed in.
 */
const WishlistSignInModal = ({ open, eventTitle, onClose }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const signInRef = useRef(null);

  useEffect(() => {
    if (open) signInRef.current?.focus();
  }, [open ]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const signIn = () => {
    navigate('/login', {
      state: { from: { pathname: location.pathname, search: location.search } },
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="wishlist-signin-title"
        aria-describedby="wishlist-signin-message"
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="wishlist-signin-title" className="text-lg font-bold text-slate-900">
          Sign in to save this event
        </h2>
        <p id="wishlist-signin-message" className="mt-2 text-sm text-slate-600">
          {eventTitle
            ? <>You need an account to add <strong>{eventTitle}</strong> to your wishlist. Sign in and we&rsquo;ll add it for you right away.</>
            : <>You need an account to save events to your wishlist. Sign in and we&rsquo;ll add it for you right away.</>}
        </p>
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            ref={signInRef}
            onClick={signIn}
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] flex-1 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
};

export default WishlistSignInModal;
