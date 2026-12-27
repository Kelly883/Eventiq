import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { payoutService } from '../services';
import { mergeById } from '../../../lib/mergeList';
import { payoutErrorMessage, withTransientRetry } from '../utils/payoutErrors';

// Summary failures keep a meaningful non-HTTP message (e.g. a service
// layer error) but HTTP bodies are mapped like everything else
// (PRD 319: no raw server text in the UI).
const summaryErrorMessage = (err, fallback) => {
  if (err?.response) return payoutErrorMessage(err, fallback);
  return err?.message && err.message !== 'Network Error' ? err.message : fallback;
};

/**
 * Organizer payouts + summary (PRD 237). Filters (incl. page/per_page)
 * are owned by the page; changing them refetches. `loading` is only the
 * first load — filter/page changes and the 60s background refresh set
 * `isRefetching` and keep previous rows on screen. A request-sequence
 * guard drops stale responses when filters change mid-flight, and a
 * summary failure is surfaced (summaryError) instead of swallowed.
 */
export const usePayouts = (filters = {}) => {
  const [payouts, setPayouts] = useState([]);
  const [meta, setMeta] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState(null);
  const [summaryError, setSummaryError] = useState(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);

  // filters is commonly passed as a fresh object literal on every render;
  // this content-based key avoids re-fetching when only the reference
  // changes, while keeping the effect's dependency array a plain,
  // statically-analyzable value instead of an inline JSON.stringify call.
  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  const fetchPayouts = useCallback(async (silent = false) => {
    const seq = ++requestSeq.current;
    if (!silent) {
      if (hasDataRef.current) setIsRefetching(true);
      else setLoading(true);
      setError(null);
    }
    try {
      // PRD 319: the silent background refresh self-heals transient
      // failures with backoff; a foreground load surfaces immediately
      // so the user gets the error banner + Retry instead of a spinner.
      const load = () => payoutService.getOrganizerPayouts(JSON.parse(filtersKey));
      const response = silent ? await withTransientRetry(load) : await load();
      if (seq !== requestSeq.current) return;
      if (silent || (JSON.parse(filtersKey).page ?? 1) > 1) {
        setPayouts((prev) => mergeById(prev, response.data || []));
      } else {
        setPayouts(response.data || []);
      }
      setMeta(response.meta || null);
      hasDataRef.current = true;
    } catch (err) {
      if (seq !== requestSeq.current) return;
      // Keep previous rows on a failed refresh; only a first-load
      // failure leaves the (empty) list with the error banner. A
      // failed background refresh is silent (PRD 319).
      if (!silent) setError(payoutErrorMessage(err, 'Failed to load payouts.'));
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
  const fetchSummary = useCallback(async (silent = false) => {
    try {
      const load = () => payoutService.getOrganizerPayoutSummary(summaryCurrency);
      const data = silent ? await withTransientRetry(load) : await load();
      setSummary(data);
      setSummaryError(null);
    } catch (err) {
      if (!silent) setSummaryError(summaryErrorMessage(err, 'Failed to load payout summary.'));
    }
  }, [summaryCurrency]);

  useEffect(() => {
    fetchPayouts();
    fetchSummary();
  }, [fetchPayouts, fetchSummary]);
  // PRD 210/237: pending amounts refresh every 60s without a page reload.
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchPayouts(true);
      fetchSummary(true);
    }, 60000);
    return () => clearInterval(timer);
  }, [fetchPayouts, fetchSummary]);

  return {
    payouts,
    meta,
    total: meta?.total ?? payouts.length,
    summary,
    loading,
    isRefetching,
    error,
    summaryError,
    refetch: () => { fetchPayouts(); fetchSummary(); },
  };
};
