import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type { AdminEvent } from '../types/admin.types';
import { normalizePagination, type AdminPagination } from '../utils/pagination';
import { showToast } from '../../../lib/api';
import { adminErrorMessage, adminErrorStatus, reportAdminError } from '../utils/adminErrors';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return adminErrorMessage(err, fallback);
};

/** Filters (incl. page/perPage) owned by the page via URL state; previous rows kept while refetching. */
export const useEventModeration = (filters: AdminListFilters = {}) => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [pagination, setPagination] = useState<AdminPagination>({
    total: 0,
    perPage: filters.perPage ?? 20,
    currentPage: filters.page ?? 1,
    lastPage: 1,
  });
  const [selectedEvent, setSelectedEvent] = useState<AdminEvent | null>(null);
  const [moderationNotes, setModerationNotes] = useState('');
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);
  const filtersKey = JSON.stringify(filters);

  const fetchEvents = useCallback(async () => {
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const parsed = JSON.parse(filtersKey) as AdminListFilters;
      const response = await adminApi.listEvents(parsed);
      if (seq !== requestSeq.current) return;
      setEvents(response.data ?? []);
      setPagination(normalizePagination(response, { page: parsed.page, perPage: parsed.perPage }));
      setError(null);
      setErrorStatus(null);
      hasDataRef.current = true;
    } catch (e) {
      if (seq !== requestSeq.current) return;
      reportAdminError(e, 'events');
      setErrorStatus(adminErrorStatus(e));
      setError(errorMessage(e, 'Failed to load events'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [filtersKey]);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents]);

  // Selected-event detail (GET /admin/events/{id}) merged over the list
  // row; failure keeps the row. Keyed by id so row-object churn from
  // list refetches does not refetch the detail.
  const selectedEventId = selectedEvent?.id;
  useEffect(() => {
    if (selectedEventId == null) return undefined;
    let cancelled = false;
    adminApi
      .getEvent(selectedEventId)
      .then((detail) => {
        if (!cancelled && detail) {
          setSelectedEvent((prev) => (prev?.id === selectedEventId ? { ...prev, ...detail } : prev));
        }
      })
      .catch(() => { /* list row remains */ });
    return () => {
      cancelled = true;
    };
  }, [selectedEventId]);

  const runAction = useCallback(
    async (action: () => Promise<AdminEvent | { pendingApproval: true; message: string }>, successTitle = 'Event updated') => {
      setActionError(null);
      setActionNotice(null);
      try {
        const updated = await action();
        if ('pendingApproval' in updated) {
          setActionNotice(
            `${updated.message} A second admin can approve it in Pending Approvals; nothing has changed yet.`,
          );
          showToast('Pending second approval', updated.message, 'warning');
          return updated;
        }
        setEvents((prev) => prev.map((ev) => (ev.id === updated.id ? updated : ev)));
        setSelectedEvent((prev) => (prev?.id === updated.id ? updated : prev));
        showToast(successTitle, updated.title ?? '', 'success');
        return updated;
      } catch (e) {
        reportAdminError(e, 'events-action');
      const message = errorMessage(e, 'Action failed');
        setActionError(message);
        showToast('Action failed', `${message} Use Retry in the dialog to try again.`, 'error');
        throw e;
      }
    },
    [],
  );

  const approveEvent = useCallback(
    (id: number, reason?: string) => runAction(() => adminApi.approveEvent(id, reason), 'Event approved'),
    [runAction],
  );
  const flagEvent = useCallback(
    (id: number, reason: string) => runAction(() => adminApi.flagEvent(id, { reason }), 'Event flagged'),
    [runAction],
  );
  const unflagEvent = useCallback(
    (id: number, reason?: string) => runAction(() => adminApi.unflagEvent(id, reason), 'Event unflagged'),
    [runAction],
  );
  const cancelEvent = useCallback(
    (id: number, reason: string) => runAction(() => adminApi.cancelEvent(id, { reason }), 'Event cancelled'),
    [runAction],
  );

  return {
    loading,
    isRefetching,
    error,
    errorStatus,
    actionError,
    actionNotice,
    events,
    total: pagination.total,
    pagination,
    selectedEvent,
    moderationNotes,
    setModerationNotes,
    setSelectedEvent,
    approveEvent,
    flagEvent,
    unflagEvent,
    cancelEvent,
    refetch: fetchEvents,
  };
};
