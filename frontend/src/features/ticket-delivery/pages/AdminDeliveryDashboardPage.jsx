import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

/**
 * Admin ticket-delivery dashboard.
 *
 * Backend contract (verified in backend/routes/api.php):
 *   GET  /admin/delivery?page&per_page&status&search  (alias of /events)
 *   GET  /admin/delivery/stats                        (aggregate counts)
 *   POST /admin/delivery/events/{id}/retry            (retry a delivery)
 *   POST /admin/delivery/events/{id}/resend           (fallback when the
 *        retry route does not exist — 404/405 only, so a delivery is
 *        never actioned twice)
 * Row/stat field names are read defensively (snake/camel variants);
 * anything the backend does not report renders as "—", never invented.
 */

const PER_PAGE = 20;
const STATUS_FILTERS = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'queued', label: 'Queued' },
  { value: 'sent', label: 'Sent' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'failed', label: 'Failed' },
];

const STAT_CARDS = [
  { key: 'total', label: 'Total deliveries', aliases: ['total', 'total_deliveries', 'count'] },
  { key: 'pending', label: 'Pending', aliases: ['pending', 'pending_count'] },
  { key: 'queued', label: 'Queued', aliases: ['queued', 'queued_count'] },
  { key: 'sent', label: 'Sent', aliases: ['sent', 'sent_count'] },
  { key: 'delivered', label: 'Delivered', aliases: ['delivered', 'delivered_count'] },
  { key: 'failed', label: 'Failed', aliases: ['failed', 'failed_count', 'failures'] },
];

const unwrap = (body) => body?.data ?? body ?? null;

const statValue = (stats, aliases) => {
  if (!stats || typeof stats !== 'object') return null;
  for (const alias of aliases) {
    const value = stats[alias];
    if (typeof value === 'number') return value;
    if (value != null && value !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
};

const normalizeRow = (row) => ({
  id: row?.id ?? null,
  ticketRef: row?.ticket_code ?? row?.ticketCode ?? row?.ticket?.code ?? row?.ticket_id ?? row?.ticketId ?? null,
  eventTitle: row?.event_title ?? row?.event?.title ?? row?.event_name ?? null,
  recipient: row?.recipient ?? row?.email ?? row?.phone ?? row?.to ?? row?.user?.email ?? null,
  channel: row?.channel ?? row?.method ?? row?.delivery_method ?? null,
  status: String(row?.status ?? '').toLowerCase() || null,
  attempts: row?.attempts ?? row?.attempt_count ?? row?.retry_count ?? null,
  lastError: row?.last_error ?? row?.error ?? row?.failure_reason ?? null,
  updatedAt: row?.updated_at ?? row?.sent_at ?? row?.delivered_at ?? row?.created_at ?? null,
});

const statusBadge = (status) => {
  switch (status) {
    case 'delivered':
    case 'sent':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'failed':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'pending':
    case 'queued':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    default:
      return 'bg-slate-50 text-slate-600 border-slate-200';
  }
};

const AdminDeliveryDashboardPage = () => {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState(null); // { type: 'success'|'error', text }

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const statsQuery = useQuery({
    queryKey: ['admin', 'delivery', 'stats'],
    queryFn: async () => unwrap((await api.get('/admin/delivery/stats')).data),
    retry: false,
  });

  const listQuery = useQuery({
    queryKey: ['admin', 'delivery', 'list', { page, status, search }],
    queryFn: async () => {
      const params = { page, per_page: PER_PAGE };
      if (status !== 'all') params.status = status;
      if (search) params.search = search;
      return (await api.get('/admin/delivery', { params })).data;
    },
    placeholderData: (previous) => previous,
    retry: false,
  });

  const retryMutation = useMutation({
    mutationFn: async (id) => {
      try {
        return await api.post(`/admin/delivery/events/${encodeURIComponent(id)}/retry`);
      } catch (err) {
        // Defensive fallback: only when the retry route itself does not
        // exist (404/405) — the delivery was not actioned, so resend
        // cannot double-send. Any other failure stays a failure.
        const code = err?.response?.status;
        if (code === 404 || code === 405) {
          return api.post(`/admin/delivery/events/${encodeURIComponent(id)}/resend`);
        }
        throw err;
      }
    },
    onSuccess: (_data, id) => {
      setNotice({ type: 'success', text: `Delivery #${id} queued for retry.` });
      queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] });
    },
    onError: (err, id) => {
      // Failure stays visible; the row keeps its real status.
      setNotice({
        type: 'error',
        text: err?.response?.data?.message || `Retry failed for delivery #${id}. It has not been re-sent.`,
      });
    },
  });

  const body = listQuery.data;
  const rawRows = Array.isArray(body) ? body : body?.data || [];
  const rows = (Array.isArray(rawRows) ? rawRows : []).map(normalizeRow);
  const meta = body?.meta || {};
  const total = meta.total ?? body?.total ?? rows.length;
  const lastPage = meta.last_page ?? body?.last_page ?? 1;
  const currentPage = meta.current_page ?? body?.current_page ?? page;
  const stats = statsQuery.data;
  const visibleStats = STAT_CARDS
    .map((card) => ({ ...card, value: statValue(stats, card.aliases) }))
    .filter((card) => card.value != null);
  const isFiltered = Boolean(search) || status !== 'all';

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Ticket Delivery</h1>
        <p className="text-sm text-slate-500 mt-1">
          Monitor ticket delivery across email, SMS and dashboard, and retry failures.
        </p>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-4 rounded-xl border text-sm ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Stats — separate query so a stats failure never hides the list. */}
      {statsQuery.isLoading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4" aria-busy="true" aria-label="Loading delivery stats">
          {STAT_CARDS.map((card) => (
            <div key={card.key} className="bg-white rounded-xl border border-slate-200 p-4">
              <div className="h-4 w-20 bg-slate-200 rounded animate-pulse mb-2" />
              <div className="h-7 w-12 bg-slate-200 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : statsQuery.isError ? (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-800" role="alert">
          Delivery stats unavailable. {statsQuery.error?.response?.data?.message || ''}{' '}
          <button type="button" onClick={() => statsQuery.refetch()} className="font-semibold underline">
            Retry stats
          </button>
        </div>
      ) : visibleStats.length > 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          {visibleStats.map((card) => (
            <div key={card.key} className="bg-white rounded-xl border border-slate-200 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{card.label}</p>
              <p className="text-2xl font-extrabold text-slate-900 mt-1">{card.value}</p>
            </div>
          ))}
        </div>
      ) : null}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <label className="sr-only" htmlFor="delivery-search">Search deliveries</label>
        <input
          id="delivery-search"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by ticket code or recipient…"
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <label className="sr-only" htmlFor="delivery-status-filter">Delivery status</label>
        <select
          id="delivery-status-filter"
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      {/* List */}
      {listQuery.isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center" aria-busy="true">
          <p className="text-sm text-slate-500">Loading deliveries…</p>
        </div>
      ) : listQuery.isError ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center" role="alert">
          <h2 className="text-lg font-bold text-slate-900 mb-2">Unable to load deliveries</h2>
          <p className="text-sm text-slate-500 mb-4">
            {listQuery.error?.response?.data?.message || 'Something went wrong. Please try again.'}
          </p>
          <button
            type="button"
            onClick={() => listQuery.refetch()}
            className="px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
          >
            Try Again
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center">
          <h2 className="text-lg font-bold text-slate-900 mb-2">
            {isFiltered ? 'No matching deliveries' : 'No deliveries yet'}
          </h2>
          <p className="text-sm text-slate-500">
            {isFiltered
              ? 'No deliveries match your search or status filter.'
              : 'Ticket deliveries will appear here once tickets are sent.'}
          </p>
          {isFiltered && (
            <button
              type="button"
              onClick={() => { setSearchInput(''); setSearch(''); setStatus('all'); setPage(1); }}
              className="mt-4 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
            >
              Clear search &amp; filter
            </button>
          )}
        </div>
      ) : (
        <div aria-busy={listQuery.isFetching}>
          <p className="text-sm text-slate-500 mb-3">
            {total} deliver{total === 1 ? 'y' : 'ies'}
            {listQuery.isFetching ? ' · updating…' : ''}
          </p>
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3 font-semibold">Ticket</th>
                  <th className="px-4 py-3 font-semibold">Recipient</th>
                  <th className="px-4 py-3 font-semibold">Channel</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Attempts</th>
                  <th className="px-4 py-3 font-semibold">Last update</th>
                  <th className="px-4 py-3 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map((row) => {
                  const retrying = retryMutation.isPending && retryMutation.variables === row.id;
                  const canRetry = row.id != null && row.status !== 'delivered';
                  return (
                    <tr key={row.id ?? `${row.ticketRef}-${row.channel}`} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <span className="font-mono font-semibold text-slate-800">{row.ticketRef ?? '—'}</span>
                        {row.eventTitle && <span className="block text-xs text-slate-400">{row.eventTitle}</span>}
                        {row.lastError && <span className="block text-xs text-red-600 mt-0.5">{row.lastError}</span>}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{row.recipient ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600 capitalize">{row.channel ?? '—'}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex px-2 py-0.5 rounded text-[11px] font-bold border ${statusBadge(row.status)}`}>
                          {row.status ?? 'unknown'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{row.attempts ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—'}
                      </td>
                      <td className="px-4 py-3">
                        {canRetry ? (
                          <button
                            type="button"
                            disabled={retryMutation.isPending}
                            onClick={() => { setNotice(null); retryMutation.mutate(row.id); }}
                            className="px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-bold border border-indigo-100 hover:bg-indigo-600 hover:text-white transition-colors disabled:opacity-50"
                          >
                            {retrying ? 'Retrying…' : row.status === 'failed' ? 'Retry' : 'Resend'}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {lastPage > 1 && (
            <div className="flex items-center justify-between pt-4">
              <button
                type="button"
                disabled={currentPage <= 1 || listQuery.isFetching}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                ← Previous
              </button>
              <p className="text-sm text-slate-500">Page {currentPage} of {lastPage}</p>
              <button
                type="button"
                disabled={currentPage >= lastPage || listQuery.isFetching}
                onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Next →
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default AdminDeliveryDashboardPage;
