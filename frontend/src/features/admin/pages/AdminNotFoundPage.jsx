import React from 'react';
import { Link, useLocation } from 'react-router-dom';

/**
 * Admin-scoped 404, rendered inside AdminLayout so the sidebar/nav stay
 * available when an admin follows a stale or mistyped /admin/* link.
 */
const AdminNotFoundPage = () => {
  const location = useLocation();

  return (
    <div className="flex items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
        <h1 className="text-4xl font-extrabold text-slate-900">404</h1>
        <h2 className="mt-2 text-xl font-bold text-slate-800">Admin page not found</h2>
        <p className="mt-2 text-sm text-slate-500">
          There is no admin page at{' '}
          <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-700">{location.pathname}</code>.
          It may have moved or the link may be mistyped.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            to="/admin"
            className="min-h-[44px] inline-flex rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Go to admin dashboard
          </Link>
          <Link
            to="/"
            className="min-h-[44px] inline-flex rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
};

export default AdminNotFoundPage;
