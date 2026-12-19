import { useState, useEffect, useCallback, useMemo } from 'react';
import { payoutService } from '../services';

const errorMessage = (err, fallback) => (
  err?.response?.data?.errors
    ? Object.values(err.response.data.errors).flat()[0]
    : err?.response?.data?.message || err?.message || fallback
);

/**
 * Admin settlements: list (paginated, filtered) + summary + policies,
 * with approve/reject/cancel/retry/process/generate actions wired to
 * POST /admin/settlements/{id}/... and /admin/settlements/generate.
 * Actions refetch list+summary and rethrow so the page can toast.
 */
export const useSettlementData = (filters = {}) => {
  const [settlements, setSettlements] = useState([]);
  const [meta, setMeta] = useState(null);
  const [summary, setSummary] = useState(null);
  const [policies, setPolicies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [actingId, setActingId] = useState(null);
  const [generating, setGenerating] = useState(false);

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  const fetchSettlements = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const parsed = JSON.parse(filtersKey);
      const response = await payoutService.getAdminSettlements(parsed);
      setSettlements(response.data || []);
      setMeta(response.meta || null);
    } catch (err) {
      setError(errorMessage(err, 'Failed to load settlements.'));
    } finally {
      setLoading(false);
    }
  }, [filtersKey]);

  const fetchSummary = useCallback(async () => {
    try {
      setSummary(await payoutService.getAdminSettlementSummary());
    } catch (err) {
      console.error('Failed to fetch settlement summary:', err);
    }
  }, []);

  const fetchPolicies = useCallback(async () => {
    try {
      setPolicies(await payoutService.getSettlementPolicies());
    } catch (err) {
      console.error('Failed to fetch policies:', err);
    }
  }, []);

  useEffect(() => {
    fetchSettlements();
    fetchSummary();
    fetchPolicies();
  }, [fetchSettlements, fetchSummary, fetchPolicies]);

  const refresh = useCallback(async () => {
    await Promise.all([fetchSettlements(), fetchSummary()]);
  }, [fetchSettlements, fetchSummary]);

  const act = useCallback(async (payoutId, fn) => {
    setActingId(payoutId);
    try {
      const result = await fn();
      await refresh();
      return result;
    } catch (err) {
      setError(errorMessage(err, 'Payout action failed.'));
      throw err;
    } finally {
      setActingId(null);
    }
  }, [refresh]);

  const approvePayout = useCallback((id) => act(id, () => payoutService.approvePayout(id)), [act]);
  const rejectPayout = useCallback((id, notes) => act(id, () => payoutService.rejectPayout(id, notes)), [act]);
  const cancelPayout = useCallback((id, notes) => act(id, () => payoutService.cancelPayout(id, notes)), [act]);
  const retryPayout = useCallback((id) => act(id, () => payoutService.retryPayout(id)), [act]);
  const processPayout = useCallback((id, gateway) => act(id, () => payoutService.processPayout(id, gateway)), [act]);

  const generateSettlements = useCallback(async (payload = {}) => {
    setGenerating(true);
    try {
      const result = await payoutService.generateSettlements(payload);
      await refresh();
      return result;
    } catch (err) {
      setError(errorMessage(err, 'Failed to generate settlements.'));
      throw err;
    } finally {
      setGenerating(false);
    }
  }, [refresh]);

  return {
    settlements,
    meta,
    summary,
    policies,
    loading,
    error,
    actingId,
    generating,
    refetch: refresh,
    approvePayout,
    rejectPayout,
    cancelPayout,
    retryPayout,
    processPayout,
    generateSettlements,
  };
};
