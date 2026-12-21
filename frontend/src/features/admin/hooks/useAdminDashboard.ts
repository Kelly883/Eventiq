import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi } from '../services/apiClient';
import type { AuditLog, DashboardAlert, DashboardMetrics } from '../types/admin.types';
import { adminErrorMessage, adminErrorStatus, reportAdminError } from '../utils/adminErrors';

export const ADMIN_DASHBOARD_STALE_TIME = 60_000;
export const ADMIN_DASHBOARD_POLL_MS = 60_000;
// Step 238: 60s client cache shared across mounts (staleTime
// semantics for this non-React-Query hook): a remount inside the
// window reuses data instead of refetching; the 60s poll refreshes.
const dashboardCache = new Map<string, { at: number; metrics: DashboardMetrics; alerts: DashboardAlert[]; activity: AuditLog[] }>();
export const clearAdminDashboardCache = () => dashboardCache.clear();

/**
 * Dashboard data with 60s polling that keeps previous data on screen:
 * `loading` is true only before the first successful load (skeleton),
 * background refreshes set `isRefetching` instead, so cards/feed never
 * unmount mid-poll and the activity filter keeps focus and value.
 * A failed poll keeps the last good data and surfaces `error` only
 * when there is nothing to show; `refreshError` otherwise.
 */
export const useAdminDashboard = (
  period = '30d',
  range?: { start?: string; end?: string },
  options: { activityLimit?: number; alertsLimit?: number; severity?: string; pollMs?: number } = {},
) => {
  const activityLimit = options.activityLimit ?? 20;
  const alertsLimit = options.alertsLimit ?? 20;
  const severity = options.severity || undefined;
  const pollMs = options.pollMs ?? ADMIN_DASHBOARD_POLL_MS;
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [activity, setActivity] = useState<AuditLog[]>([]);
  const [alerts, setAlerts] = useState<DashboardAlert[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);

  const rangeStart = range?.start;
  const rangeEnd = range?.end;
  const cacheKey = JSON.stringify([period, rangeStart, rangeEnd, activityLimit, alertsLimit, severity]);
  const fetchData = useCallback(async (force = false) => {
    const cached = dashboardCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.at < ADMIN_DASHBOARD_STALE_TIME) {
      setMetrics(cached.metrics);
      setAlerts(cached.alerts);
      setActivity(cached.activity);
      setLastUpdatedAt(new Date(cached.at));
      setLoading(false);
      hasDataRef.current = true;
      return;
    }
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const [metricsData, alertsData, activityData] = await Promise.all([
        adminApi.getMetrics(period, rangeStart || rangeEnd ? { start: rangeStart, end: rangeEnd } : undefined),
        adminApi.getAlerts(alertsLimit, severity),
        adminApi.getActivityFeed(activityLimit),
      ]);
      if (seq !== requestSeq.current) return;
      setMetrics(metricsData);
      setAlerts(alertsData);
      setActivity(activityData);
      setError(null);
      setErrorStatus(null);
      setRefreshError(null);
      setLastUpdatedAt(new Date());
      dashboardCache.set(cacheKey, { at: Date.now(), metrics: metricsData, alerts: alertsData, activity: activityData });
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
      reportAdminError(e, 'dashboard');
      const message = adminErrorMessage(e, 'Failed to load dashboard');
      if (hasDataRef.current) setRefreshError(message);
      else { setError(message); setErrorStatus(adminErrorStatus(e)); }
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [period, rangeStart, rangeEnd, activityLimit, alertsLimit, severity, cacheKey]);

  useEffect(() => {
    void fetchData();
    const intervalId = setInterval(() => {
      // Don't churn (or steal focus cycles) while the tab is hidden.
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchData(true);
    }, pollMs);
    return () => clearInterval(intervalId);
  }, [fetchData, pollMs]);

  return { loading, isRefetching, error, errorStatus, refreshError, metrics, activity, alerts, lastUpdatedAt, refetch: () => fetchData(true) };
};
