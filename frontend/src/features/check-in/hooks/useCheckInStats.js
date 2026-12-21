import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';

/**
 * Step 233 check-in stats state with delta polling: first load is a
 * full fetch; the 5s auto-refresh sends `since=<lastUpdateAt>` and
 * the server answers { changed:false, lastUpdateAt } when nothing
 * moved, so unchanged polls neither re-render counts nor flicker.
 * Hidden tabs skip ticks; 429 backs off with a friendly message;
 * 401 is handled by the api interceptor (session-expired redirect).
 */
export function useCheckInStats(eventId, { enabled = true, intervalMs = 5000 } = {}) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdateAt, setLastUpdateAt] = useState(null);
  const lastUpdateRef = useRef(null);
  const hasStatsRef = useRef(false);
  const requestSeq = useRef(0);
  const timerRef = useRef(null);

  const fetchStats = useCallback(async (silent = false) => {
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    try {
      const params = { event_id: eventId || undefined };
      if (silent && lastUpdateRef.current) params.since = lastUpdateRef.current;
      const response = await api.get('/venue/check-ins/stats', { params });
      if (requestSeq.current !== seq) return;
      const data = response.data?.data || response.data;
      if (data?.lastUpdateAt) {
        lastUpdateRef.current = data.lastUpdateAt;
        setLastUpdateAt(data.lastUpdateAt);
      }
      if (data?.changed === false) {
        setError('');
        return; // delta: counts unchanged, keep current stats
      }
      setStats(data);
      hasStatsRef.current = true;
      setError('');
    } catch (err) {
      if (requestSeq.current !== seq) return;
      if (!hasStatsRef.current || !silent) {
        setError(err?.response?.status === 429
          ? 'Too many requests — stats will refresh automatically in a few seconds.'
          : err?.response?.data?.message || 'Failed to load statistics.');
      }
    } finally {
      if (requestSeq.current === seq && !silent) setLoading(false);
    }
  }, [eventId]);

  const stopAutoRefresh = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);

  const startAutoRefresh = useCallback(() => {
    stopAutoRefresh();
    timerRef.current = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchStats(true);
    }, intervalMs);
  }, [fetchStats, intervalMs, stopAutoRefresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    hasStatsRef.current = false;
    lastUpdateRef.current = null;
    setLastUpdateAt(null);
    fetchStats();
    startAutoRefresh();
    return () => { stopAutoRefresh(); requestSeq.current += 1; };
  }, [enabled, fetchStats, startAutoRefresh, stopAutoRefresh]);

  return {
    stats, loading, error, lastUpdateAt,
    totalCapacity: stats?.totalCapacity ?? stats?.total ?? 0,
    totalCheckedIn: stats?.totalCheckedIn ?? stats?.checked_in ?? 0,
    totalRemaining: stats?.totalRemaining ?? stats?.remaining ?? 0,
    totalVoid: stats?.totalVoid ?? stats?.void ?? 0,
    checkInRate: stats?.rate ?? 0,
    fetchStats, startAutoRefresh, stopAutoRefresh,
  };
}
