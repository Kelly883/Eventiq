import React from 'react';
export const ErrorBanner = ({ error, onRetry }) => {
  if (!error) return null;
  const message = typeof error === 'string' ? error : error?.message ?? 'Something went wrong.';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 p-4 text-red-800" role="alert">
      <span className="text-sm">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}
          className="min-h-[44px] rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 sm:min-h-0">
          Retry</button>)}
    </div>);
};
export default ErrorBanner;
