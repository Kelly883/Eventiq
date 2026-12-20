import React from 'react';
import { Link } from 'react-router-dom';
import { useEventModeration } from '../hooks/useEventModeration';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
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
      showToast('Export failed', e?.response?.data?.message || e?.message || 'Could not export events.', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Event Moderation</h1>
        <div className="flex gap-2">
          <Link
            to="/admin/events?status=draft"
            className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50"
          >
            Pending approvals (drafts)
          </Link>
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={() => refetch()}
            disabled={isRefetching}
          >
            {isRefetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <EventFilters filters={filters} onFiltersChange={handleFiltersChange} />

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800" role="alert">{error} <button type="button" className="ml-2 min-h-[44px] underline" onClick={() => refetch()}>Retry</button></div>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <EventTable loading={loading} events={events} onRowClick={(e) => setSelectedEvent(e)} />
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
          <div>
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
