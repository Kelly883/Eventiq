import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi } from '../services/apiClient';
import type { AuditLog, DashboardAlert, DashboardMetrics } from '../types/admin.types';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

/**
 * Dashboard data with 30s polling that keeps previous data on screen:
 * `loading` is true only before the first successful load (skeleton),
 * background refreshes set `isRefetching` instead, so cards/feed never
 * unmount mid-poll and the activity filter keeps focus and value.
 * A failed poll keeps the last good data and surfaces `error` only
 * when there is nothing to show; `refreshError` otherwise.
 */
export const useAdminDashboard = (period = '30d', range?: { start?: string; end?: string }) => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [activity, setActivity] = useState<AuditLog[]>([]);
  const [alerts, setAlerts] = useState<DashboardAlert[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);

  const rangeStart = range?.start;
  const rangeEnd = range?.end;
  const fetchData = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const [metricsData, alertsData, activityData] = await Promise.all([
        adminApi.getMetrics(period, rangeStart || rangeEnd ? { start: rangeStart, end: rangeEnd } : undefined),
        adminApi.getAlerts(20),
        adminApi.getActivityFeed(20),
      ]);
      if (seq !== requestSeq.current) return;
      setMetrics(metricsData);
      setAlerts(alertsData);
      setActivity(activityData);
      setError(null);
      setRefreshError(null);
      setLastUpdatedAt(new Date());
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
      const message = errorMessage(e, 'Failed to load dashboard');
      if (hasDataRef.current) setRefreshError(message);
      else setError(message);
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [period, rangeStart, rangeEnd]);

  useEffect(() => {
    void fetchData();
    const intervalId = setInterval(() => {
      // Don't churn (or steal focus cycles) while the tab is hidden.
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchData();
    }, 30000);
    return () => clearInterval(intervalId);
  }, [fetchData]);

  return { loading, isRefetching, error, refreshError, metrics, activity, alerts, lastUpdatedAt, refetch: fetchData };
};
