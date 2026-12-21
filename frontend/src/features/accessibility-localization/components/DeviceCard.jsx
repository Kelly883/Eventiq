import React, { useState } from 'react';
import SyncStatusBadge from './SyncStatusBadge';

const TYPE_ICONS = { phone: '▯', tablet: '▭', desktop: '▢' };

/** One registered device. Edit/Remove render only when the caller wires
 * real callbacks — no dead buttons. Name is inline-editable when
 * onRename is provided. */
export default function DeviceCard({ device, onEdit, onRemove, onRename }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(device.name ?? '');
  const summary = device.accessibilitySummary
    ?? (device.accessibility
      ? `Font: ${device.accessibility.fontSize ?? 16}px, High Contrast: ${device.accessibility.highContrast ? 'On' : 'Off'}`
      : null);

  const commitRename = () => {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== device.name) onRename?.(device, name);
    else setDraft(device.name ?? '');
  };

  return (
    <article aria-label={`Device ${device.name ?? ''}`} className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className="text-xl text-slate-500">{TYPE_ICONS[device.type] ?? TYPE_ICONS.desktop}</span>
          <div className="min-w-0">
            {editing ? (
              <input
                aria-label="Device name"
                value={draft}
                autoFocus
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') { setDraft(device.name ?? ''); setEditing(false); }
                }}
                className="rounded border border-slate-300 px-2 py-1 text-sm"
              />
            ) : (
              <h3 className="truncate font-semibold text-slate-900">{device.name ?? 'Unnamed device'}</h3>
            )}
            <dl className="mt-1 space-y-0.5 text-xs text-slate-600">
              {device.language && (
                <div className="flex flex-wrap gap-1 [&_dd]:min-w-0 [&_dd]:break-words"><dt className="font-semibold">Language:</dt><dd>{device.language}</dd></div>
              )}
              {summary && (
                <div className="flex flex-wrap gap-1 [&_dd]:min-w-0 [&_dd]:break-words"><dt className="font-semibold">Accessibility:</dt><dd>{summary}</dd></div>
              )}
              <div className="flex flex-wrap gap-1 [&_dd]:min-w-0 [&_dd]:break-words">
                <dt className="font-semibold">Last sync:</dt>
                <dd>{device.lastSyncTime ? new Date(device.lastSyncTime).toLocaleString() : 'Never'}</dd>
              </div>
            </dl>
          </div>
        </div>
        <SyncStatusBadge status={device.syncStatus} message={device.syncMessage} />
      </div>
      {(onEdit || onRemove || onRename) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {onRename && !editing && (
            <button type="button" onClick={() => setEditing(true)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Rename
            </button>
          )}
          {onEdit && (
            <button type="button" onClick={() => onEdit(device)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Edit
            </button>
          )}
          {onRemove && (
            <button type="button" onClick={() => onRemove(device)} className="rounded-lg border border-red-200 px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-50">
              Remove
            </button>
          )}
        </div>
      )}
    </article>
  );
}
