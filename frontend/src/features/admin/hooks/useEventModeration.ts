import { useCallback, useEffect, useState } from 'react';
import { adminApi, type AdminListFilters } from '../services/apiClient';
import type { AdminEvent } from '../types/admin.types';

const errorMessage = (e: unknown, fallback: string): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message ?? err?.message ?? fallback;
};

export const useEventModeration = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState<AdminEvent | null>(null);
  const [filters, setFilters] = useState<AdminListFilters>({});
  const [moderationNotes, setModerationNotes] = useState('');

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.listEvents(filters);
      setEvents(response.data);
      setTotal(response.total);
    } catch (e) {
      setError(errorMessage(e, 'Failed to load events'));
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents]);

  const runAction = useCallback(async (action: () => Promise<AdminEvent>) => {
    setActionError(null);
    try {
      const updated = await action();
      setEvents((prev) => prev.map((ev) => (ev.id === updated.id ? updated : ev)));
      setSelectedEvent((prev) => (prev?.id === updated.id ? updated : prev));
      return updated;
    } catch (e) {
      setActionError(errorMessage(e, 'Action failed'));
      throw e;
    }
  }, []);

  const flagEvent = useCallback(
    (id: number, reason: string) => runAction(() => adminApi.flagEvent(id, { reason })),
    [runAction]
  );
  const unflagEvent = useCallback(
    (id: number, reason?: string) => runAction(() => adminApi.unflagEvent(id, reason)),
    [runAction]
  );
  const cancelEvent = useCallback(
    (id: number, reason: string) => runAction(() => adminApi.cancelEvent(id, { reason })),
    [runAction]
  );

  return {
    loading,
    error,
    actionError,
    events,
    total,
    selectedEvent,
    filters,
    setFilters,
    moderationNotes,
    setModerationNotes,
    setSelectedEvent,
    flagEvent,
    unflagEvent,
    cancelEvent,
    refetch: fetchEvents,
  };
};
