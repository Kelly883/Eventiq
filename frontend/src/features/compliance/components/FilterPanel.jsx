import React from 'react';
import {
  AUDIT_LOG_ACTIONS,
  AUDIT_LOG_TARGET_TYPES,
  AUDIT_LOG_STATUSES,
  COMPLIANCE_CLASSIFICATIONS,
} from '../types/audit';

const label = (value) =>
  value.replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const FilterPanel = ({ filters, onFiltersChange }) => {
  const update = (patch) => onFiltersChange?.({ ...(filters || {}), ...patch });

  return (
    <div className="bg-white shadow rounded-lg p-4">
      <div className="text-sm font-semibold text-gray-900">Filters</div>
      <div className="mt-3 flex gap-3 flex-wrap">
        <input
          className="border rounded px-3 py-2 text-sm"
          placeholder="Search logs..."
          value={filters?.query ?? ''}
          onChange={(e) => update({ query: e.target.value })}
        />
        <select
          className="border rounded px-3 py-2 text-sm"
          value={filters?.action ?? ''}
          onChange={(e) => update({ action: e.target.value })}
        >
          <option value="">All actions</option>
          {AUDIT_LOG_ACTIONS.map((action) => (
            <option key={action} value={action}>
              {label(action)}
            </option>
          ))}
        </select>
        <select
          className="border rounded px-3 py-2 text-sm"
          value={filters?.targetType ?? ''}
          onChange={(e) => update({ targetType: e.target.value })}
        >
          <option value="">All entities</option>
          {AUDIT_LOG_TARGET_TYPES.map((targetType) => (
            <option key={targetType} value={targetType}>
              {label(targetType)}
            </option>
          ))}
        </select>
        <select
          className="border rounded px-3 py-2 text-sm"
          value={filters?.status ?? ''}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="">All statuses</option>
          {AUDIT_LOG_STATUSES.map((status) => (
            <option key={status} value={status}>
              {label(status)}
            </option>
          ))}
        </select>
        <select
          className="border rounded px-3 py-2 text-sm"
          value={filters?.classification ?? ''}
          onChange={(e) => update({ classification: e.target.value })}
        >
          <option value="">All classifications</option>
          {COMPLIANCE_CLASSIFICATIONS.map((classification) => (
            <option key={classification} value={classification}>
              {label(classification)}
            </option>
          ))}
        </select>
        <input
          type="date"
          className="border rounded px-3 py-2 text-sm"
          value={filters?.start ?? ''}
          onChange={(e) => update({ start: e.target.value })}
        />
        <input
          type="date"
          className="border rounded px-3 py-2 text-sm"
          value={filters?.end ?? ''}
          onChange={(e) => update({ end: e.target.value })}
        />
      </div>
    </div>
  );
};

export { FilterPanel };
