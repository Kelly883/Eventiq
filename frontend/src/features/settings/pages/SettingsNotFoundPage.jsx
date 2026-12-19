import React from 'react';
import { Link, useLocation } from 'react-router-dom';

// Unknown /settings/* URLs used to silently bounce to Account, which
// looked like the link had worked. Say plainly that the page does not
// exist and offer the real sections instead (no redirect loop).
const SettingsNotFoundPage = () => {
  const location = useLocation();
  return (
    <div className="bg-white border border-amber-200 rounded-xl shadow-sm p-6" role="alert">
      <h2 className="text-2xl font-bold text-slate-900">Settings page not found</h2>
      <p className="mt-2 text-sm text-slate-600">
        There is no settings page at{' '}
        <span className="font-mono text-slate-900">{location.pathname}</span>. It may have
        moved or the link may be mistyped.
      </p>
      <Link
        to="/settings/account"
        className="mt-4 inline-block px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
      >
        Go to Account settings
      </Link>
    </div>
  );
};

export default SettingsNotFoundPage;
