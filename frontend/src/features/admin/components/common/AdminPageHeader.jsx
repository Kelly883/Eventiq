import React from 'react';
import { AdminIcon, adminIconName } from './AdminIcon';

/**
 * Shared header for admin subpages: gradient icon chip, title,
 * subtitle and optional actions in one compact card, so every
 * section (Roles, Users, Approvals, …) opens with the same
 * hierarchy instead of a plain spa-page__title heading.
 * The dashboard keeps its own gradient hero and does not use this.
 */
export const AdminPageHeader = ({
  icon,
  title,
  subtitle,
  actions,
  headingRef,
  headingTabIndex,
}) => (
  <div className="relative mb-5 overflow-hidden rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <span
      aria-hidden="true"
      className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-b from-indigo-600 via-violet-500 to-rose-500"
    />
    <div className="flex flex-wrap items-center gap-3 pl-2 sm:gap-4">
      {icon ? (
        <span
          aria-hidden="true"
          className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-rose-500 text-xl text-white shadow-md shadow-indigo-200"
        >
          {adminIconName(icon) ? <AdminIcon name={icon} size={22} /> : icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-600">
          EventIQ Admin
        </p>
        <h1
          ref={headingRef}
          tabIndex={headingTabIndex}
          className="truncate text-xl font-extrabold tracking-tight text-slate-900 focus:outline-none sm:text-2xl"
        >
          {title}
        </h1>
        {subtitle ? (
          <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </div>
  </div>
);

export default AdminPageHeader;
