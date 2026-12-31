import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api';
import { MetricCard } from '../../delivery/components/MetricCard';
import { DeliveryStatusBadge } from '../../delivery/components/DeliveryStatusBadge';
import { deliveryLoadErrorMessage } from '../utils/deliveryErrors';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';
import { escapeCsvCell } from '../../admin/utils/csv';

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
  { key: 'delivered_last_24h', label: 'Delivered (24h)', aliases: ['delivered_last_24h'] },
  { key: 'success_rate', label: 'Success rate', aliases: ['success_rate'], suffix: '%' },
  { key: 'failed', label: 'Failed deliveries', aliases: ['failed', 'failed_count', 'failures'] },
  { key: 'avg_delivery_seconds', label: 'Avg delivery time', aliases: ['avg_delivery_seconds'], format: (v) => (v >= 60 ? `${Math.round(v / 60)}m` : `${Math.round(v)}s`) },
  { key: 'total', label: 'Total deliveries', aliases: ['total', 'total_deliveries', 'count'] },
  { key: 'pending', label: 'Pending', aliases: ['pending', 'pending_count'] },
];

const unwrap = (body) => body?.data ?? body ?? null;

const statValue = (stats, aliases) => {
  if (!stats || typeof stats !== 'object') return null;
  for (const alias of aliases) {
    const value = stats[alias] ?? stats.by_status?.[alias];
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

const AdminDeliveryDashboardPage = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState(null); // { type: 'success'|'error', text }
  const [channel, setChannel] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [realtime, setRealtime] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const [bulkIds, setBulkIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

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
    refetchInterval: realtime ? 30000 : false,
  });

  const invalidRange = Boolean(startDate && endDate && endDate < startDate);
  // Bulk selection is scoped to the visible list: filter/page changes
  // clear it so retry can never include rows no longer shown.
  useEffect(() => { setBulkIds(new Set()); }, [page, status, search, channel, startDate, endDate]);
  const listQuery = useQuery({
    enabled: !invalidRange,
    queryKey: ['admin', 'delivery', 'list', { page, status, search, channel, startDate, endDate }],
    queryFn: async () => {
      const params = { page, per_page: PER_PAGE };
      if (status !== 'all') params.status = status;
      if (channel !== 'all') params.channel = channel;
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;
      if (search) params.search = search;
      return (await api.get('/admin/delivery', { params })).data;
    },
    placeholderData: (previous) => previous,
    retry: false,
    refetchInterval: realtime ? 30000 : false,
  });

  useEffect(() => {
    if (listQuery.error?.response?.status === 401 || statsQuery.error?.response?.status === 401) {
      navigate('/login');
    }
  }, [listQuery.error, statsQuery.error, navigate]);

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
        text: 'Retry failed, please try again. It has not been re-sent.',
      });
    },
  });

  // PRD 313: placeholderData vanishes on error, so retain the last
  // successful list body to keep previous results on filter failure.
  const [lastBody, setLastBody] = useState(null);
  useEffect(() => {
    if (listQuery.data) setLastBody(listQuery.data);
  }, [listQuery.data]);
  const body = listQuery.data ?? (listQuery.isError ? lastBody : undefined);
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
  const isFiltered = Boolean(search) || status !== 'all' || channel !== 'all' || startDate || endDate;
  const byChannel = stats?.by_channel && typeof stats.by_channel === 'object' ? stats.by_channel : null;
  const channelTotal = byChannel ? Object.values(byChannel).reduce((a, b) => a + (Number(b) || 0), 0) : 0;

  const exportCsv = () => {
    try {
      const esc = escapeCsvCell;
      const csvRows = [
        ['delivery_id', 'ticket', 'event', 'recipient', 'method', 'status', 'timestamp', 'retry_count'],
        ...rows.map((r) => [r.id ?? '', r.ticketRef ?? '', r.eventTitle ?? '', r.recipient ?? '', r.channel ?? '', r.status ?? '', r.updatedAt ?? '', r.attempts ?? '']),
      ];
      const blob = new Blob([csvRows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'delivery-report.csv';
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setNotice({ type: 'error', text: 'Export failed, please try again.' });
    }
  };

  // Bulk retry runs the real per-event retry endpoint sequentially and
  // reports partial failure honestly.
  const bulkRetry = async () => {
    const ids = [...bulkIds];
    if (ids.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    setNotice(null);
    const failures = [];
    for (const id of ids) {
      try {
        await api.post(`/admin/delivery/events/${encodeURIComponent(id)}/retry`);
      } catch { failures.push(id); }
    }
    setBulkIds(new Set(failures));
    setBulkBusy(false);
    queryClient.invalidateQueries({ queryKey: ['admin', 'delivery'] });
    setNotice(failures.length > 0
      ? { type: 'error', text: `${ids.length - failures.length} of ${ids.length} deliveries queued for retry; ${failures.length} failed and remain selected.` }
      : { type: 'success', text: `${ids.length} deliver${ids.length === 1 ? 'y' : 'ies'} queued for retry.` });
  };

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div>
        <Link to="/admin" className="min-h-[44px] mb-2 inline-block text-sm font-medium text-indigo-600 hover:text-indigo-800">
          ← Back to admin dashboard
        </Link>
        <AdminPageHeader icon="📦" title="Ticket Delivery" subtitle="Monitor ticket delivery across email, SMS and dashboard, and retry failures." />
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
            <MetricCard key={card.key} label={card.label} value={0} loading />
          ))}
        </div>
      ) : statsQuery.isError ? (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-800" role="alert">
          Delivery stats unavailable.{' '}
          <button type="button" onClick={() => statsQuery.refetch()} className="min-h-[44px] inline-flex items-center justify-center font-semibold underline">
            Retry stats
          </button>
        </div>
      ) : visibleStats.length > 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          {visibleStats.map((card) => (
            <MetricCard key={card.key} label={card.label} value={card.format ? card.format(card.value) : `${card.value}${card.suffix || ''}`} />
          ))}
        </div>
      ) : null}

      {byChannel && channelTotal > 0 && (
        <section aria-label="Delivery method breakdown" className="bg-white rounded-xl border border-slate-200 p-4">
          <h2 className="text-sm font-bold text-slate-800 mb-3">Delivery method breakdown</h2>
          <ul className="space-y-2">
            {Object.entries(byChannel).map(([name, count]) => {
              const pct = Math.round(((Number(count) || 0) / channelTotal) * 100);
              return (
                <li key={name} className="flex items-center gap-3 text-sm">
                  <span className="w-20 min-w-0 shrink truncate capitalize text-slate-600 sm:w-24">{name}</span>
                  <span className="min-w-0 flex-1 h-3 rounded bg-slate-100 overflow-hidden">
                    <span className="block h-full bg-indigo-500" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="shrink-0 text-right text-slate-600 sm:w-16">{count} ({pct}%)</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Filters */}
      <div className="flex flex-col flex-wrap gap-3 sm:flex-row">
        <label className="sr-only" htmlFor="delivery-search">Search deliveries</label>
        <input
          id="delivery-search"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by ticket code or recipient…"
          className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <label className="sr-only" htmlFor="delivery-channel-filter">Delivery method</label>
        <select
          id="delivery-channel-filter"
          value={channel}
          onChange={(e) => { setChannel(e.target.value); setPage(1); }}
          className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          <option value="all">All methods</option>
          <option value="email">Email</option>
          <option value="sms">SMS</option>
          <option value="dashboard">Dashboard</option>
        </select>
        <label className="sr-only" htmlFor="delivery-start-date">From date</label>
        <input id="delivery-start-date" type="date" value={startDate} max={endDate || undefined}
          onChange={(e) => { setStartDate(e.target.value); setPage(1); }}
          className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <label className="sr-only" htmlFor="delivery-end-date">To date</label>
        <input id="delivery-end-date" type="date" value={endDate} min={startDate || undefined}
          onChange={(e) => { setEndDate(e.target.value); setPage(1); }}
          className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={realtime} onChange={(e) => setRealtime(e.target.checked)} />
          Real-time updates
        </label>
        <button type="button" onClick={exportCsv} disabled={rows.length === 0}
          className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          Export CSV
        </button>
        <label className="sr-only" htmlFor="delivery-status-filter">Delivery status</label>
        <select
          id="delivery-status-filter"
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      {invalidRange && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800" role="alert">
          End date must be on or after the start date.
        </div>
      )}
      {listQuery.isError && rows.length > 0 && (
        <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-800" role="alert">
          Could not update deliveries — something went wrong. Showing previous results.
        </div>
      )}

      {/* List */}
      {listQuery.isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 text-center sm:p-12" aria-busy="true">
          <p className="text-sm text-slate-500">Loading deliveries…</p>
        </div>
      ) : listQuery.isError && rows.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 text-center sm:p-12" role="alert">
          <h2 className="text-lg font-bold text-slate-900 mb-2">Unable to load deliveries</h2>
          <p className="text-sm text-slate-500 mb-4">
            {deliveryLoadErrorMessage(listQuery.error, 'admin')}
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
        <div className="bg-white rounded-xl border border-slate-200 p-6 text-center sm:p-12">
          <h2 className="text-lg font-bold text-slate-900 mb-2">
            {isFiltered ? 'No matching deliveries' : 'No delivery events yet'}
          </h2>
          <p className="text-sm text-slate-500">
            {isFiltered
              ? 'No deliveries match your search or status filter.'
              : 'Ticket deliveries will appear here once tickets are sent.'}
          </p>
          {isFiltered && (
            <button
              type="button"
              onClick={() => { setSearchInput(''); setSearch(''); setStatus('all'); setChannel('all'); setStartDate(''); setEndDate(''); setPage(1); }}
              className="mt-4 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
            >
              Clear search &amp; filter
            </button>
          )}
        </div>
      ) : (
        <div aria-busy={listQuery.isFetching}>
          {bulkIds.size > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3" role="region" aria-label="Bulk actions">
              <span className="text-sm font-medium text-indigo-900">{bulkIds.size} selected</span>
              <button type="button" disabled={bulkBusy} onClick={() => void bulkRetry()}
                className="min-h-[44px] inline-flex items-center justify-center rounded bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
                {bulkBusy ? 'Retrying…' : 'Retry selected'}
              </button>
              <button type="button" disabled={bulkBusy} onClick={() => setBulkIds(new Set())}
                className="min-h-[44px] inline-flex items-center justify-center rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700">
                Clear selection
              </button>
            </div>
          )}
          <p className="text-sm text-slate-500 mb-3">
            {total} deliver{total === 1 ? 'y' : 'ies'}
            {listQuery.isFetching ? ' · updating…' : ''}
          </p>
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3"><span className="sr-only">Select for bulk retry</span></th>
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
                    <React.Fragment key={row.id ?? `${row.ticketRef}-${row.channel}`}>
                    <tr className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Select delivery ${row.id} for bulk retry`}
                          checked={bulkIds.has(row.id)}
                          disabled={row.id == null || row.status === 'delivered'}
                          onChange={(e) => setBulkIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(row.id); else next.delete(row.id);
                            return next;
                          })}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <span className="font-mono font-semibold text-slate-800">{row.ticketRef ?? '—'}</span>
                        {row.eventTitle && <span className="block text-xs text-slate-400">{row.eventTitle}</span>}
                        {row.lastError && <span className="block text-xs text-red-600 mt-0.5">{row.lastError}</span>}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{row.recipient ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-600 capitalize">{row.channel ?? '—'}</td>
                      <td className="px-4 py-3">
                        <DeliveryStatusBadge status={row.status || 'unknown'} label={row.status ?? 'unknown'} size="sm" />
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
                            className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-bold border border-indigo-100 hover:bg-indigo-600 hover:text-white transition-colors disabled:opacity-50"
                          >
                            {retrying ? 'Retrying…' : row.status === 'failed' ? 'Retry' : 'Resend'}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                        <button
                          type="button"
                          aria-expanded={expandedId === row.id}
                          aria-label={`${expandedId === row.id ? 'Hide' : 'Show'} details for delivery ${row.id}`}
                          onClick={() => setExpandedId(expandedId === row.id ? null : row.id)}
                          className="min-h-[44px] inline-flex items-center justify-center ml-2 px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          {expandedId === row.id ? 'Hide' : 'Details'}
                        </button>
                      </td>
                    </tr>
                    {expandedId === row.id && (
                      <tr className="bg-slate-50">
                        <td colSpan={8} className="px-4 py-3 text-sm text-slate-600">
                          <ul className="space-y-1">
                            <li>Recipient: {row.recipient ?? '—'}</li>
                            <li>Method: {row.channel ?? '—'} · Status: {row.status ?? '—'} · Attempts: {row.attempts ?? '—'}</li>
                            {row.lastError && <li className="text-red-600">Error: {row.lastError}</li>}
                            <li>Last update: {row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—'}</li>
                          </ul>
                        </td>
                      </tr>
                    )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {lastPage > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
              <button
                type="button"
                disabled={currentPage <= 1 || listQuery.isFetching}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                ← Previous
              </button>
              <p className="text-sm text-slate-500">Page {currentPage} of {lastPage}</p>
              <button
                type="button"
                disabled={currentPage >= lastPage || listQuery.isFetching}
                onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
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
