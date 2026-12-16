import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../services/apiClient';
import type { AuditLog, DashboardAlert, DashboardMetrics } from '../types/admin.types';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

export const useAdminDashboard = (period = '30d') => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [activity, setActivity] = useState<AuditLog[]>([]);
  const [alerts, setAlerts] = useState<DashboardAlert[]>([]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [metricsData, alertsData, activityData] = await Promise.all([
        adminApi.getMetrics(period),
        adminApi.getAlerts(20),
        adminApi.getActivityFeed(20),
      ]);
      setMetrics(metricsData);
      setAlerts(alertsData);
      setActivity(activityData);
    } catch (e) {
      setError(errorMessage(e, 'Failed to load dashboard'));
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    void fetchData();
    const intervalId = setInterval(() => void fetchData(), 30000);
    return () => clearInterval(intervalId);
  }, [fetchData]);

  return { loading, error, metrics, activity, alerts, refetch: fetchData };
};
