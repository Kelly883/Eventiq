import React from 'react';
import { Link } from 'react-router-dom';
import { useEventModeration } from '../hooks/useEventModeration';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
import { AdminPageHeader } from '../components/common/AdminPageHeader';
import { adminApi } from '../services/apiClient';
import { exportAdminList } from '../utils/exportList';
import { datedFilename } from '../utils/csv';
import { showToast } from '../../../lib/api';
import {
  EventTable,
  EventDetailsPanel,
  EventFilters,
  ModerationNotes,
} from '../components/events';
import { adminErrorMessage, reportAdminError } from '../utils/adminErrors';
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';

const AdminEventModerationPage = () => {
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    search: '',
    status: '',
    category: '',
  });
  const {
    loading,
    isRefetching,
    error,
    errorStatus,
    events,
    selectedEvent,
    pagination,
    moderationNotes,
    setModerationNotes,
    setSelectedEvent,
    approveEvent,
    flagEvent,
    unflagEvent,
    cancelEvent,
    actionError,
    actionNotice,
    refetch,
  } = useEventModeration(filters);
  const [exporting, setExporting] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState(() => new Set());
  const [bulkReason, setBulkReason] = React.useState('');
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [bulkResult, setBulkResult] = React.useState('');

  const toggleSelect = (event, checked) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (checked) next.add(event.id); else next.delete(event.id);
    return next;
  });

  // PRD 211 bulk approve/flag/cancel via the bulk endpoint; cancel
  // of events with paid sales returns pending_approval per item
  // (maker-checker), reported as such — never as cancelled.
  const runBulk = async (action) => {
    if (!selectedIds.size || bulkBusy) return;
    if (action !== 'approve' && !bulkReason.trim()) {
      setBulkResult(`A reason is required to ${action} events.`);
      return;
    }
    if (!window.confirm(`${action[0].toUpperCase() + action.slice(1)} ${selectedIds.size} event(s)?`)) return;
    setBulkBusy(true);
    setBulkResult('');
    try {
      const result = await adminApi.bulkEvents({
        action, ids: [...selectedIds], reason: bulkReason.trim() || undefined,
      });
      const pending = result.results.filter((r) => r.pending_approval);
      const failures = result.results.filter((r) => !r.ok);
      setBulkResult(`Bulk ${action}: ${result.succeeded} succeeded, ${result.failed} failed`
        + (pending.length ? `, ${pending.length} pending second-admin approval` : '')
        + (failures.length ? ` — ${failures.map((f) => `#${f.id}: ${f.message ?? 'failed'}`).join('; ')}` : '.'));
      setSelectedIds(new Set(failures.map((f) => f.id)));
      refetch();
    } catch (e) {
      setBulkResult(adminErrorMessage(e, `Bulk ${action} failed.`));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleFiltersChange = (next) => {
    const { page: _page, perPage: _perPage, ...rest } = next;
    setValues(rest, { replace: rest.search !== filters.search });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const result = await exportAdminList({
        resource: 'events',
        filters,
        listFn: (f) => adminApi.listEvents(f),
        filename: datedFilename('admin-events'),
        columns: [
          { key: 'id', label: 'id' },
          { key: 'title', label: 'title' },
          { key: 'organizerName', label: 'organizerName' },
          { key: 'status', label: 'status' },
          { key: 'category', label: 'category' },
          { key: 'ticketsSold', label: 'ticketsSold' },
          { key: 'attendeeCount', label: 'attendeeCount' },
          { key: 'revenue', label: 'revenue' },
          { key: 'startDatetime', label: 'startDatetime' },
          { key: 'venueName', label: 'venueName' },
        ],
      });
      showToast(
        'Export downloaded',
        result.truncated
          ? `CSV downloaded but truncated at ${result.rows} rows — narrow the filters for a complete export.`
          : 'Events CSV downloaded.',
        result.truncated ? 'warning' : 'success',
      );
    } catch (e) {
      reportAdminError(e, 'events-export'); showToast('Export failed', adminErrorMessage(e, 'Could not export events.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (errorStatus === 403) return <AdminAccessDenied pageName="event moderation" />;
  return (
    <div className="space-y-6">
      <AdminPageHeader icon="📅" title="Event Moderation" subtitle="Review, approve and moderate platform events." actions={(
        <>
          <Link
            to="/admin/events?status=pending_review"
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50"
          >
            Pending approvals
          </Link>
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button
            type="button"
            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={() => refetch()}
            disabled={isRefetching}
          >
            {isRefetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </>
      )} />

      <EventFilters filters={filters} onFiltersChange={handleFiltersChange} />

      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3" role="region" aria-label="Bulk event actions">
          <span className="text-sm font-medium text-indigo-900">{selectedIds.size} selected</span>
          <label className="sr-only" htmlFor="bulk-event-reason">Reason for bulk action</label>
          <input id="bulk-event-reason" value={bulkReason}
            onChange={(e) => setBulkReason(e.target.value)}
            placeholder="Reason (required to flag/cancel)"
            className="min-h-[44px] min-w-0 max-w-full flex-1 rounded border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:flex-none" />
          <button type="button" disabled={bulkBusy} onClick={() => runBulk('approve')}
            className="min-h-[44px] inline-flex items-center justify-center rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50">
            Bulk approve
          </button>
          <button type="button" disabled={bulkBusy || !bulkReason.trim()} onClick={() => runBulk('flag')}
            className="min-h-[44px] inline-flex items-center justify-center rounded bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50">
            Bulk flag
          </button>
          <button type="button" disabled={bulkBusy || !bulkReason.trim()} onClick={() => runBulk('cancel')}
            className="min-h-[44px] inline-flex items-center justify-center rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
            Bulk cancel
          </button>
          <button type="button" disabled={bulkBusy} onClick={() => setSelectedIds(new Set())}
            className="min-h-[44px] inline-flex items-center justify-center rounded bg-white border px-3 py-1.5 text-sm text-gray-900 disabled:opacity-50">
            Clear selection
          </button>
          {bulkBusy && <span role="status" className="text-sm text-indigo-700">Working…</span>}
        </div>
      )}
      {bulkResult && <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{bulkResult}</p>}

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800" role="alert">{error} <button type="button" className="ml-2 min-h-[44px] underline" onClick={() => refetch()}>Retry</button></div>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="p-4 grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="min-w-0 xl:col-span-2">
            <EventTable loading={loading} events={events} onRowClick={(e) => setSelectedEvent(e)}
              selectedIds={selectedIds} onToggleSelect={toggleSelect} />
            <PaginationControls
              page={pagination.currentPage}
              lastPage={pagination.lastPage}
              perPage={pagination.perPage}
              total={pagination.total}
              disabled={isRefetching}
              onPageChange={setPage}
              onPerPageChange={setPerPage}
              label="Events pagination"
            />
          </div>
          <div className="min-w-0">
            <EventDetailsPanel
              loading={loading}
              event={selectedEvent}
              notes={moderationNotes}
              actionError={actionError}
              actionNotice={actionNotice}
              onApprove={approveEvent}
              onFlag={flagEvent}
              onUnflag={unflagEvent}
              onCancel={cancelEvent}
            />
            <ModerationNotes
              notes={moderationNotes}
              onChange={(notes) => setModerationNotes(notes)}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminEventModerationPage;
