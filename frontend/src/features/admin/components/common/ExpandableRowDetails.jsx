import React from 'react';
import { StatusBadge } from './StatusBadge';
import { RoleBadge } from './RoleBadge';
const SKIP = new Set(['password', 'token', 'secret']);
const human = (k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** Full record details for an expanded AdminTable row. type: user|event|payment. */
export const ExpandableRowDetails = ({ data, type }) => {
  if (!data) return <p className="text-sm text-slate-500">No details available.</p>;
  const entries = Object.entries(data).filter(([k, v]) => !SKIP.has(k) && v != null && typeof v !== 'object');
  return (
    <div className="rounded-lg bg-slate-50 p-4">
      <div className="mb-3 flex flex-wrap gap-2">
        {data.status && <StatusBadge status={data.status} type={type} />}
        {data.role && <RoleBadge role={data.role} />}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
        {entries.map(([k, v]) => (
          <div key={k}><dt className="font-medium text-slate-600">{human(k)}</dt>
            <dd className="break-words text-slate-900">{typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}</dd></div>))}
      </dl>
    </div>);
};
export default ExpandableRowDetails;
