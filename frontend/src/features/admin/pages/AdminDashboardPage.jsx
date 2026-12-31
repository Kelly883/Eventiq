import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAdminDashboard } from '../hooks/useAdminDashboard';
import { ActivityFeed, AlertsSection, QuickStatsSection, NavigationTiles } from '../components/dashboard';
import { requestNotificationPermissionAndToken } from '../../../config/firebase';
import { showToast } from '../../../lib/api';
import { downloadCsv, datedFilename } from '../utils/csv';
import { formatMoney, periodLabel } from '../utils/metrics';
import '../../../styles/shared-pages.css';
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';

const PERIODS = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all_time', label: 'All time' },
];


const TREND_TEXT = { up: '▲ Up', down: '▼ Down', flat: 'No change' };

const AdminDashboardPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const period = PERIODS.some((p) => p.value === searchParams.get('period'))
    ? searchParams.get('period')
    : '30d';
  const rangeStart = searchParams.get('start') ?? '';
  const rangeEnd = searchParams.get('end') ?? '';
  const customRange = /^\d{4}-\d{2}-\d{2}$/.test(rangeStart) && /^\d{4}-\d{2}-\d{2}$/.test(rangeEnd) && rangeEnd >= rangeStart
    ? { start: rangeStart, end: rangeEnd } : undefined;
  const [activityLimit, setActivityLimit] = useState(20);
  const [severity, setSeverity] = useState('');
  const { loading, isRefetching, error, errorStatus, refreshError, metrics, activity, alerts, lastUpdatedAt, refetch } =
    useAdminDashboard(period, customRange, { activityLimit, severity: severity || undefined });
  const [notificationStatus, setNotificationStatus] = useState(() => {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });
  const [enabling, setEnabling] = useState(false);
  const [filter, setFilter] = useState('');

  const handleEnableNotifications = async () => {
    setEnabling(true);
    try {
      const token = await requestNotificationPermissionAndToken();
      if (token) {
        setNotificationStatus('granted');
        showToast('Notifications enabled', 'You will now receive push notifications.', 'success');
      } else if (Notification.permission === 'denied') {
        setNotificationStatus('denied');
        showToast('Permission denied', 'Please enable notifications in your browser settings.', 'warning');
      } else {
        setNotificationStatus(Notification.permission);
      }
    } catch {
      setNotificationStatus('denied');
      showToast('Could not enable notifications', 'Push notifications are not supported in this browser.', 'error');
    } finally {
      setEnabling(false);
    }
  };

  const exportActivities = () => {
    try {
      downloadCsv(
        datedFilename('activity-feed'),
        [
          { key: 'id', label: 'id' },
          { key: 'action', label: 'action' },
          { key: 'targetType', label: 'targetType' },
          { key: 'targetId', label: 'targetId' },
          { key: 'performedByName', label: 'performedByName' },
          { key: 'status', label: 'status' },
          { key: 'createdAt', label: 'createdAt' },
        ],
        activity ?? [],
      );
      showToast('Export downloaded', 'Activity feed CSV downloaded.', 'success');
    } catch (err) {
      console.error('CSV export error:', err);
      showToast('Export failed', 'Could not export activity feed.', 'error');
    }
  };

  const renderNotificationCard = () => {
    if (notificationStatus === 'granted') return null;
    if (notificationStatus === 'denied') {
      return (
        <div className="spa-alert spa-alert--warning" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h3 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>Push notifications are blocked</h3>
            <p style={{ fontSize: '12px', margin: '4px 0 0' }}>
              You previously dismissed the permission prompt. To re-enable notifications, click the lock icon in your browser's address bar and update the notification permission for this site.
            </p>
          </div>
          <button type="button" onClick={handleEnableNotifications} disabled={enabling} className="spa-btn spa-btn--primary w-full sm:w-auto">
            {enabling ? 'Checking...' : 'Try Again'}
          </button>
        </div>
      );
    }
    if (notificationStatus === 'unsupported') {
      return (
        <div className="spa-alert spa-alert--info">
          <h3 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>Push notifications unavailable</h3>
          <p style={{ fontSize: '12px', margin: '4px 0 0' }}>Your browser or context doesn't support push notifications. Use HTTPS or localhost for the best experience.</p>
        </div>
      );
    }
    return (
      <div className="spa-alert spa-alert--info" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h3 style={{ fontSize: '14px', fontWeight: 600, margin: 0 }}>Enable push notifications</h3>
          <p style={{ fontSize: '12px', margin: '4px 0 0' }}>Stay alerted on new events, refunds, and security events.</p>
        </div>
        <button type="button" onClick={handleEnableNotifications} disabled={enabling} className="spa-btn spa-btn--primary w-full sm:w-auto">
          {enabling ? 'Enabling...' : 'Enable'}
        </button>
      </div>
    );
  };

  if (errorStatus === 403) {
    return (
      <div className="spa-page admin-dashboard"><div className="spa-container">
        <AdminAccessDenied pageName="the admin dashboard" />
      </div></div>
    );
  }
  if (error && !metrics) {
    // PRD 320: skeleton placeholders stay up behind the error banner —
    // no stale metrics are presented as current.
    return (
      <div className="spa-page admin-dashboard">
        <div className="spa-container">
          <div className="spa-alert spa-alert--error" role="alert">
            {error}{' '}
            <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button>
          </div>
          <div role="status" aria-label="Loading dashboard" aria-busy="true"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ marginTop: 12 }}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} aria-hidden="true" className="animate-pulse rounded-xl border border-gray-200 bg-gray-100" style={{ height: 96 }} />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const periodText = customRange ? `${customRange.start} to ${customRange.end}` : periodLabel(metrics?.period ?? period);
  const revenueByCurrency = metrics?.revenueByCurrency ?? [];

  return (
    <div className="spa-page admin-dashboard">
      <div className="spa-container">
        <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-4 text-white shadow-lg shadow-indigo-200 sm:p-6">
          <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-16 right-24 h-32 w-32 rounded-full bg-white/10" />
          <div className="relative flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-white/75">EventIQ</p>
              <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">Admin Dashboard</h1>
              <p className="mt-1 text-sm text-white/85">
                {metrics && metrics.pendingApprovals > 0
                  ? `${metrics.pendingApprovals} item${metrics.pendingApprovals === 1 ? '' : 's'} waiting for approval.`
                  : 'Platform health, approvals and activity at a glance.'}
              </p>
            </div>
          <label className="flex w-full items-center justify-between gap-3 text-sm font-medium text-white/90 sm:w-auto sm:justify-start">
            Period{' '}
            <select
              className="min-h-[44px] min-w-0 flex-1 rounded-xl border-0 bg-white px-3 py-2 text-base font-semibold text-indigo-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-white sm:flex-none sm:text-sm"
              value={period}
              aria-label="Metrics period"
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (e.target.value === '30d') next.delete('period');
                else next.set('period', e.target.value);
                setSearchParams(next);
              }}
            >
              {PERIODS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </label>
          </div>
          <dl className="relative mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Dashboard summary">
            <div className="col-span-2 min-w-0 rounded-2xl bg-white/15 px-4 py-3">
              <dt className="text-xs font-semibold uppercase tracking-wide text-white/80">Revenue ({periodText})</dt>
              {revenueByCurrency.length > 0 ? revenueByCurrency.map((row) => (
                <dd key={row.currency} className="mt-1 break-words text-2xl font-extrabold sm:text-3xl">{formatMoney(row.gross, row.currency)}</dd>
              )) : (
                <dd className="mt-1 break-words text-2xl font-extrabold sm:text-3xl">{metrics?.totalRevenue ?? '—'}</dd>
              )}
              {metrics && <dd className="mt-1 text-xs text-white/80">{TREND_TEXT[metrics.revenueTrend]} vs previous period</dd>}
            </div>
            <div className="min-w-0 rounded-2xl bg-white/15 px-3 py-3 sm:px-4">
              <dt className="text-xs font-semibold uppercase tracking-wide text-white/80">Payment volume</dt>
              <dd className="mt-1 text-lg font-bold">{metrics?.paymentVolume ?? '—'}</dd>
              {metrics && <dd className="mt-1 text-xs text-white/80">{TREND_TEXT[metrics.transactionsTrend]} vs previous period</dd>}
            </div>
            <div className="min-w-0 rounded-2xl bg-white/15 px-3 py-3 sm:px-4">
              <dt className="text-xs font-semibold uppercase tracking-wide text-white/80">Open alerts</dt>
              <dd className="mt-1 text-lg font-bold">{loading && !alerts ? '—' : (alerts ?? []).length}</dd>
            </div>
          </dl>
        </section>

        {renderNotificationCard()}
        {refreshError && (
          <div className="spa-alert spa-alert--warning" role="alert">
            Couldn't refresh dashboard data ({refreshError}). Showing data from{' '}
            {lastUpdatedAt ? lastUpdatedAt.toLocaleTimeString() : 'the last successful load'}.
          </div>
        )}

        <div className="mb-4">
          <AlertsSection loading={loading} data={alerts} severity={severity} onSeverityChange={setSeverity} />
        </div>

        <div className="mb-4"><QuickStatsSection loading={loading} data={metrics} /></div>

        <div className="mb-4"><NavigationTiles /></div>

        <div style={{ margin: '12px 0' }} className="flex flex-wrap items-center gap-2">
          <button type="button" className="spa-btn flex-1 border border-slate-300 bg-white sm:flex-none" onClick={() => refetch()} disabled={isRefetching}>
            {isRefetching ? 'Refreshing…' : 'Refresh'}
          </button>
          <button type="button" className="spa-btn flex-1 border border-slate-300 bg-white sm:flex-none" onClick={exportActivities} disabled={!activity?.length}>Export activity CSV</button>
          <label className="flex w-full items-center justify-between gap-3 text-xs text-gray-600 sm:w-auto sm:justify-start">
            Activity items{' '}
            <select aria-label="Activity items" value={activityLimit}
              onChange={(e) => setActivityLimit(Number(e.target.value))}
              className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-base focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:flex-none sm:text-sm">
              {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {lastUpdatedAt && (
            <span className="w-full text-xs text-gray-500 sm:w-auto" aria-live="polite">
              Updated {lastUpdatedAt.toLocaleTimeString()} · auto-refreshes every 60 seconds
            </span>
          )}
        </div>

        <ActivityFeed
          loading={loading}
          data={activity}
          filter={filter}
          onFilterChange={(e) => setFilter(e.target.value)}
          onClearFilter={() => setFilter('')}
        />
      </div>
    </div>
  );
};

export default AdminDashboardPage;
