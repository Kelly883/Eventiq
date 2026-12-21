import React from 'react';

export const ReconciliationReport = ({ loading, report }) => {
  if (loading && !report) return <div className="animate-pulse h-20 bg-gray-100 rounded" />;
  const byStatus = report?.byStatus ?? {};
  const statuses = Object.entries(byStatus);
  return (
    <div>
      <div className="text-sm font-semibold text-gray-900">Reconciliation Report</div>
      {statuses.length === 0 ? (
        <div className="text-sm text-gray-500 mt-1">No payments in range</div>
      ) : (
        <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[480px] text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="py-2 px-2">Status</th>
              <th className="py-2 px-2">Count</th>
              <th className="py-2 px-2">Gross</th>
              <th className="py-2 px-2">Fees</th>
              <th className="py-2 px-2">Net</th>
            </tr>
          </thead>
          <tbody>
            {statuses.map(([status, row]) => (
              <tr key={status} className="border-b">
                <td className="py-2 px-2 font-medium text-gray-900">{status}</td>
                <td className="py-2 px-2 text-gray-600">{row.count}</td>
                <td className="py-2 px-2 text-gray-600">{row.gross}</td>
                <td className="py-2 px-2 text-gray-600">{row.fees}</td>
                <td className="py-2 px-2 text-gray-600">{row.net}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
};
