import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type {
  AdminPayment,
  ReconciliationChartPoint,
  ReconciliationReport,
} from '../types/admin.types';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

export const usePaymentReconciliation = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payments, setPayments] = useState<AdminPayment[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedPayment, setSelectedPayment] = useState<AdminPayment | null>(null);
  const [filters, setFilters] = useState<AdminListFilters>({});
  const [report, setReport] = useState<ReconciliationReport | null>(null);
  const [chart, setChart] = useState<ReconciliationChartPoint[]>([]);

  const fetchPayments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.getReconciliation(filters);
      setPayments(response.data);
      setTotal(response.total);
      setReport(response.report);
      setChart(response.chart);
    } catch (e) {
      setError(errorMessage(e, 'Failed to load payments'));
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void fetchPayments();
  }, [fetchPayments]);

  return {
    loading,
    error,
    payments,
    total,
    selectedPayment,
    filters,
    setFilters,
    report,
    chart,
    setSelectedPayment,
    refetch: fetchPayments,
  };
};
