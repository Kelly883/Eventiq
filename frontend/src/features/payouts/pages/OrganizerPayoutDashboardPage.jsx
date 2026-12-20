import React, { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { usePayouts } from '../hooks';
import { SummaryCards, PayoutTable, FilterBar } from '../components';

const OrganizerPayoutDashboardPage = () => {
  const [filters, setFilters] = useState({});
  const { payouts, summary, loading, error } = usePayouts(filters);

  const navClass = ({ isActive }) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  return (
    <div className="space-y-6">
      <nav aria-label="Organizer" className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-4">
        <NavLink to="/dashboard" end className={navClass}>Dashboard</NavLink>
        <NavLink to="/dashboard/organizer" className={navClass}>Organizer Dashboard</NavLink>
        <NavLink to="/organizer/events" className={navClass}>My Events</NavLink>
        <NavLink to="/organizer/payouts" className={navClass}>Payouts</NavLink>
        <NavLink to="/organizer/settings" className={navClass}>Organizer Settings</NavLink>
      </nav>
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">My Payouts</h1>
          <p className="text-sm text-gray-500 mt-1">Payments for your events only. For platform-wide settlement data, ask an admin.</p>
        </div>
      </div>

      {error && (
        <div className="p-4 text-red-700 bg-red-100 rounded-md">
          {error}
        </div>
      )}

      <SummaryCards summary={summary} />

      <FilterBar filters={filters} onFiltersChange={setFilters} />

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable payouts={payouts} loading={loading} />
      </div>
    </div>
  );
};

export default OrganizerPayoutDashboardPage;
