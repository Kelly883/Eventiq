import React from 'react';
import { Link } from 'react-router-dom';

const severityClass = {
  critical: 'bg-red-50 text-red-800 border-red-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  info: 'bg-blue-50 text-blue-800 border-blue-200',
};

export const AlertsSection = ({ loading, data }) => {
  if (loading && !(data || []).length) return <div className="animate-pulse h-24 bg-gray-100 rounded" />;
  const alerts = data ?? [];
  return (
    <div className="p-4">
      <h2 className="font-semibold text-gray-900">Alerts</h2>
      {alerts.length === 0 ? (
        <div className="mt-2 text-sm text-gray-500">No alerts</div>
      ) : (
        <ul className="mt-2 space-y-2">
          {alerts.map((alert) => (
            <li key={alert.id} className={`p-3 rounded border text-sm ${severityClass[alert.severity] ?? severityClass.info}`}>
              <div className="font-medium">{alert.title}</div>
              <div>{alert.description}</div>
              <div className="mt-1 text-xs opacity-75">
                {alert.timestamp ? new Date(alert.timestamp).toLocaleString() : ''}
                {alert.actionUrl && (
                  <>
                    {' · '}
                    <Link className="underline" to={alert.actionUrl}>View</Link>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
