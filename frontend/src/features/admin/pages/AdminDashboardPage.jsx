import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAdminDashboard } from '../hooks/useAdminDashboard';
import { MetricCard, ActivityFeed, AlertsSection, QuickStatsSection, NavigationTiles } from '../components/dashboard';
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


const HERO_ICONS = {
  revenue: (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>),
  events: (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>),
  flagged: (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22v-7" /></svg>),
  payments: (<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></svg>),
};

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
          <button onClick={handleEnableNotifications} disabled={enabling} className="spa-btn spa-btn--primary">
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
        <button onClick={handleEnableNotifications} disabled={enabling} className="spa-btn spa-btn--primary">
          {enabling ? 'Enabling...' : 'Enable'}
        </button>
      </div>
    );
  };

  if (errorStatus === 403) {
    return (
      <div className="spa-page"><div className="spa-container">
        <AdminAccessDenied pageName="the admin dashboard" />
      </div></div>
    );
  }
  if (error && !metrics) {
    // PRD 320: skeleton placeholders stay up behind the error banner —
    // no stale metrics are presented as current.
    return (
      <div className="spa-page">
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
    <div className="spa-page">
      <div className="spa-container">
        <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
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
          <label className="text-sm font-medium text-white/90">
            Period{' '}
            <select
              className="min-h-[44px] rounded-xl border-0 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-white"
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
          <dl className="relative mt-5 flex flex-wrap gap-2" aria-label="Dashboard summary">
            <div className="min-w-[7.5rem] rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
              <dd className="text-xl font-extrabold leading-none sm:text-2xl">{loading && !metrics ? '—' : metrics?.pendingApprovals ?? '—'}</dd>
              <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">Pending approvals</dt>
            </div>
            <div className="min-w-[7.5rem] rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
              <dd className="text-xl font-extrabold leading-none sm:text-2xl">{loading && !metrics ? '—' : metrics?.activeEvents ?? '—'}</dd>
              <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">Active events</dt>
            </div>
            <div className="min-w-[7.5rem] rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
              <dd className="text-xl font-extrabold leading-none sm:text-2xl">{loading && !alerts ? '—' : (alerts ?? []).length}</dd>
              <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">Open alerts</dt>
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

        <div className="mb-4"><NavigationTiles /></div>

        <div className="mb-4"><QuickStatsSection loading={loading} data={metrics} /></div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            loading={loading}
            icon={HERO_ICONS.revenue}
            accent="emerald"
            title={`Revenue (${periodText})`}
            subtitle="Successful payments, by currency"
            trend={metrics?.revenueTrend}
            trendLabel={metrics ? `Revenue ${metrics.revenueTrend} vs previous ${periodText.replace('last ', '')}` : undefined}
          >
            {revenueByCurrency.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {revenueByCurrency.map((row) => (
                  <li key={row.currency} className="text-xl font-bold text-gray-900">
                    {formatMoney(row.gross, row.currency)}
                    {row.orders !== undefined && (
                      <span className="ml-2 text-xs font-normal text-gray-500">{row.orders} orders</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-2">
                <span className="text-2xl font-bold text-gray-900">{metrics?.totalRevenue ?? '—'}</span>
                <span className="block text-xs text-gray-500">All currencies combined (API total)</span>
              </div>
            )}
          </MetricCard>
          <MetricCard
            loading={loading}
            icon={HERO_ICONS.events}
            accent="indigo"
            title="Active events"
            subtitle="Published and not yet ended (current)"
            value={metrics?.activeEvents}
            trend={metrics?.eventsTrend}
            trendLabel={metrics ? `Events created ${metrics.eventsTrend} vs previous ${periodText.replace('last ', '')}` : undefined}
          />
          <MetricCard
            loading={loading}
            icon={HERO_ICONS.flagged}
            accent="rose"
            title="Flagged events & blocking fraud"
            subtitle="Current count"
            value={metrics?.flaggedTransactions}
          />
          <MetricCard
            loading={loading}
            icon={HERO_ICONS.payments}
            accent="violet"
            title={`Payment volume (${periodText})`}
            subtitle="Number of payments, trend only"
            value={metrics ? { up: '▲ Up', down: '▼ Down', flat: '● Flat' }[metrics.transactionsTrend] : undefined}
            trendLabel={metrics ? `vs previous ${periodText.replace('last ', '')}` : undefined}
          />
        </div>
        <div style={{ margin: '12px 0' }} className="flex flex-wrap items-center gap-2">
          <button type="button" className="spa-btn" onClick={() => refetch()} disabled={isRefetching}>
            {isRefetching ? 'Refreshing…' : 'Refresh'}
          </button>
          <button type="button" className="spa-btn" onClick={exportActivities}>Export activity CSV</button>
          <label className="text-xs text-gray-600">
            Activity items{' '}
            <select aria-label="Activity items" value={activityLimit}
              onChange={(e) => setActivityLimit(Number(e.target.value))}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
              {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-600">
            Alert severity{' '}
            <select aria-label="Alert severity" value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
          </label>
          {lastUpdatedAt && (
            <span className="text-xs text-gray-500" aria-live="polite">
              Updated {lastUpdatedAt.toLocaleTimeString()} · auto-refreshes every 60 seconds
            </span>
          )}
        </div>

        <div className="spa-grid spa-grid--3">
          <div className="min-w-0 md:col-span-2">
            <ActivityFeed
              loading={loading}
              data={activity}
              filter={filter}
              onFilterChange={(e) => setFilter(e.target.value)}
              onClearFilter={() => setFilter('')}
            />
          </div>
          <div className="min-w-0">
            <AlertsSection loading={loading} data={alerts} />
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminDashboardPage;
