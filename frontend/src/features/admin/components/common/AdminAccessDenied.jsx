import React from 'react';
import { Link, useNavigate } from 'react-router-dom';

/**
 * PRD 320: per-page 403 state. A 403 from an admin API means the
 * account is not (or no longer) an admin for this page — show a
 * full-page Access Denied with a way back, not a banner over an
 * empty table that looks like missing data.
 */
export const AdminAccessDenied = ({ pageName = 'this page' }) => {
  const navigate = useNavigate();
  return (
    <div
      role="alert"
      className="mx-auto w-full max-w-xl rounded-2xl border border-red-200 bg-red-50 p-8 text-center"
    >
      <h1 className="text-xl font-bold text-red-900">Access Denied</h1>
      <p className="mt-2 text-sm text-red-800">
        Access Denied — only admins can view this page. Your account does
        not have permission to view {pageName}. If your role changed
        recently, sign out and back in; otherwise ask a super admin for access.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="min-h-[44px] rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-800 hover:bg-red-100"
        >
          Go back
        </button>
        <Link
          to="/dashboard"
          className="inline-flex min-h-[44px] items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
        >
          Go to my dashboard
        </Link>
      </div>
    </div>
  );
};
export default AdminAccessDenied;
