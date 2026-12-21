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
        <div className="spa-page__header" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <h1 className="spa-page__title">Admin Dashboard</h1>
          <label className="text-sm text-gray-600">
            Period{' '}
            <select
              className="border rounded px-2 py-1.5 text-sm bg-white"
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

        {renderNotificationCard()}
        {refreshError && (
          <div className="spa-alert spa-alert--warning" role="alert">
            Couldn't refresh dashboard data ({refreshError}). Showing data from{' '}
            {lastUpdatedAt ? lastUpdatedAt.toLocaleTimeString() : 'the last successful load'}.
          </div>
        )}

        <NavigationTiles />

        <QuickStatsSection loading={loading} data={metrics} />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <MetricCard
            loading={loading}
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
            title="Active events"
            subtitle="Published and not yet ended (current)"
            value={metrics?.activeEvents}
            trend={metrics?.eventsTrend}
            trendLabel={metrics ? `Events created ${metrics.eventsTrend} vs previous ${periodText.replace('last ', '')}` : undefined}
          />
          <MetricCard
            loading={loading}
            title="Flagged events & blocking fraud"
            subtitle="Current count"
            value={metrics?.flaggedTransactions}
          />
          <MetricCard
            loading={loading}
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
              className="rounded border border-gray-300 px-2 py-1 text-sm">
              {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-600">
            Alert severity{' '}
            <select aria-label="Alert severity" value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="rounded border border-gray-300 px-2 py-1 text-sm">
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
