import React from 'react';
import { Link } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';

const NotFoundPage = () => {
  const { user } = useAuthContext();

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-xl text-center bg-white rounded-xl border border-slate-200 p-6 shadow-sm sm:p-10">
        <h1 className="text-4xl font-extrabold text-slate-900">404</h1>
        <h2 className="mt-2 text-xl font-bold text-slate-800">Page not found</h2>
        <p className="mt-2 break-words text-sm text-slate-500">
          The page you are looking for does not exist or may have moved.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            to="/"
            className="inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545]"
          >
            Go home
          </Link>
          {user ? (
            <Link
              to="/dashboard"
              className="inline-flex px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700"
            >
              Go to dashboard
            </Link>
          ) : (
            <Link
              to="/login"
              className="inline-flex px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700"
            >
              Sign in
            </Link>
          )}
        </div>
      </div>
    </div>
  );
};

export default NotFoundPage;
