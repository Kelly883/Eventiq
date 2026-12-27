import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { payoutService } from '../services';
import { mergeById } from '../../../lib/mergeList';
import { payoutErrorMessage } from '../utils/payoutErrors';

const errorMessage = (err, fallback) => payoutErrorMessage(err, fallback);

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
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState(null);
  const [summaryError, setSummaryError] = useState(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);
  const [actingId, setActingId] = useState(null);
  const [generating, setGenerating] = useState(false);

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  const fetchSettlements = useCallback(async (silent = false) => {
    const seq = ++requestSeq.current;
    if (!silent) {
      // Loading is only the first load; filter/page changes keep the
      // previous rows visible (isRefetching) so the table never flashes.
      if (hasDataRef.current) setIsRefetching(true);
      else setLoading(true);
      setError(null);
    }
    try {
      const parsed = JSON.parse(filtersKey);
      const response = await payoutService.getAdminSettlements(parsed);
      if (seq !== requestSeq.current) return; // stale filter response
      if (silent || (JSON.parse(filtersKey).page ?? 1) > 1) {
        setSettlements((prev) => mergeById(prev, response.data || []));
      } else {
        setSettlements(response.data || []);
      }
      setMeta(response.meta || null);
      hasDataRef.current = true;
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err, 'Failed to load settlements.'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [filtersKey]);

  const summaryCurrency = (() => {
    try { return JSON.parse(filtersKey).currency || undefined; } catch { return undefined; }
  })();
  const fetchSummary = useCallback(async () => {
    try {
      setSummary(await payoutService.getAdminSettlementSummary(summaryCurrency));
      setSummaryError(null);
    } catch (err) {
      setSummaryError(errorMessage(err, 'Failed to load settlement summary.'));
    }
  }, [summaryCurrency]);

  const fetchPolicies = useCallback(async () => {
    try {
      setPolicies(await payoutService.getSettlementPolicies());
    } catch (err) {
      setSummaryError(errorMessage(err, 'Failed to load settlement policies.'));
    }
  }, []);

  useEffect(() => {
    fetchSettlements();
    fetchSummary();
    fetchPolicies();
  }, [fetchSettlements, fetchSummary, fetchPolicies]);
  // PRD 210: admin metrics refresh every 30s (silent).
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchSettlements(true); fetchSummary();
    }, 30000);
    return () => clearInterval(timer);
  }, [fetchSettlements, fetchSummary]);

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
    total: meta?.total ?? settlements.length,
    summary,
    policies,
    loading,
    isRefetching,
    error,
    summaryError,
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
