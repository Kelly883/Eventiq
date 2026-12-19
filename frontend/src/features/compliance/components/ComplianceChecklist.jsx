import React from 'react';

/** Checklist items normalized by complianceService: { id, title, description, done, status }. */
const ComplianceChecklist = ({ loading, checklist }) => {
  if (loading && !(checklist || []).length) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  const items = checklist || [];
  return (
    <div className="bg-white shadow rounded-lg p-4">
      <div className="text-sm font-semibold text-gray-900">Compliance checklist</div>
      <div className="mt-3 space-y-2">
        {items.length === 0 ? (
          <div className="text-sm text-gray-500">No checklist items</div>
        ) : (
          items.map((it, idx) => {
            const done = it.done ?? it.completed ?? false;
            const title = it.title ?? it.name ?? it.label ?? 'Item';
            return (
              <div key={it.id ?? idx} className="flex items-center justify-between gap-3 text-sm">
                <div>
                  <div className="text-gray-900">{title}</div>
                  {it.description && <div className="text-gray-500">{it.description}</div>}
                </div>
                <div className={done ? 'text-green-700' : 'text-gray-500'}>{done ? 'Done' : (it.status || 'Pending')}</div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export { ComplianceChecklist };
