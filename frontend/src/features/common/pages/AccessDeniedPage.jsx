import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { getUserRoles, getDashboardTarget } from '../../../lib/authRoles';
import { useAuthContext } from '../../../features/auth/context/AuthContext';

const AccessDeniedPage = ({ title = 'Access Denied', message = 'You do not have permission to access this page.' }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuthContext();
  const roles = getUserRoles(user);

  const getRoleBasedFallback = () => {
    if (!user) return '/login';
    return getDashboardTarget(roles);
  };

  const handleGoBack = () => {
    const from = location.state?.from;
    // Primary: role-based fallback — always safe, works for bookmarked/direct access.
    // Secondary: if the user came from an admin path and is still an admin, go there.
    if (from && roles.includes('admin')) {
      const fromPath = new URL(from, window.location.origin).pathname;
      if (fromPath.startsWith('/admin')) {
        navigate(fromPath, { replace: true });
        return;
      }
    }
    navigate(getRoleBasedFallback(), { replace: true });
  };

  React.useEffect(() => {
    if (location.state?.message) {
      showToast('Access Denied', location.state.message, 'warning');
    }
  }, [location.state?.message]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="max-w-md w-full min-w-0 bg-white p-6 rounded-xl border border-red-100 shadow-sm text-center sm:p-8">
        <div className="flex justify-center mb-4">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 text-red-600">
            <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m0 3.75h.008v.008H12v-.008zm.008-6.905a9 9 0 11-2.25-.241.75.75 0 00.626.825 1.5 1.5 0 10-1.5-1.5A1.5 1.5 0 0112 15z" />
            </svg>
          </div>
        </div>
        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 mb-2 rounded-full text-xs font-semibold uppercase tracking-wider bg-red-100 text-red-700">
          <span>Error 403</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-900 mb-2">
          {title.includes('403') ? title : `403: ${title}`}
        </h1>
        <p className="text-slate-600 mb-6">{message}</p>
        <div className="flex flex-wrap gap-3 justify-center">
          <button type="button"
            onClick={handleGoBack}
            className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 transition-colors"
          >
            ← Go Back
          </button>
          <button type="button"
            onClick={() => navigate(getRoleBasedFallback(), { replace: true })}
            className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition-colors"
          >
            Dashboard
          </button>
        </div>
      </div>
    </div>
  );
};

export default AccessDeniedPage;
