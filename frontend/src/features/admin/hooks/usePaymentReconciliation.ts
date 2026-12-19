import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type {
  AdminPayment,
  ReconciliationChartPoint,
  ReconciliationReport,
} from '../types/admin.types';
import { normalizePagination, type AdminPagination } from '../utils/pagination';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

/** Filters (incl. page/perPage) owned by the page via URL state; previous rows kept while refetching. */
export const usePaymentReconciliation = (filters: AdminListFilters = {}) => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payments, setPayments] = useState<AdminPayment[]>([]);
  const [pagination, setPagination] = useState<AdminPagination>({
    total: 0,
    perPage: filters.perPage ?? 20,
    currentPage: filters.page ?? 1,
    lastPage: 1,
  });
  const [selectedPayment, setSelectedPayment] = useState<AdminPayment | null>(null);
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [chart, setChart] = useState<ReconciliationChartPoint[]>([]);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);
  const filtersKey = JSON.stringify(filters);

  const fetchPayments = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const parsed = JSON.parse(filtersKey) as AdminListFilters;
      const response = await adminApi.getReconciliation(parsed);
      if (seq !== requestSeq.current) return;
      setPayments(response.data ?? []);
      setPagination(normalizePagination(response, { page: parsed.page, perPage: parsed.perPage }));
      setReport(response.report ?? null);
      setChart(response.chart ?? []);
      setError(null);
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(e, 'Failed to load payments'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [filtersKey]);

  useEffect(() => {
    void fetchPayments();
  }, [fetchPayments]);

  return {
    loading,
    isRefetching,
    error,
    payments,
    total: pagination.total,
    pagination,
    selectedPayment,
    report,
    chart,
    setSelectedPayment,
    refetch: fetchPayments,
  };
};
