import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import type { PublicEvent } from '../types/shared';

/**
 * Public event discovery hooks.
 *
 * GET /events and GET /events/{id} return EventPublicResource payloads
 * (venue/start_date/image_url/ticket_price/tickets_remaining/ticket_tiers),
 * wrapped in Laravel's { data: ... } resource envelope.
 */

interface UseEventResult {
  event: PublicEvent | null;
  isLoading: boolean;
  error: Error | null;
}

export function useEvent(eventId: number | string | null | undefined): UseEventResult {
  const [event, setEvent] = useState<PublicEvent | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(eventId));
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!eventId) {
      setEvent(null);
      setIsLoading(false);
      return undefined;
    }
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    api
      .get(`/events/${encodeURIComponent(String(eventId))}`)
      .then((res) => {
        if (cancelled) return;
        setEvent((res.data?.data ?? res.data ?? null) as PublicEvent | null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setEvent(null);
        setError(err instanceof Error ? err : new Error('Failed to load event'));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  return { event, isLoading, error };
}

interface UseEventsResult {
  events: PublicEvent[];
  isLoading: boolean;
  error: Error | null;
}

export function useEvents(params?: Record<string, string>): UseEventsResult {
  const [events, setEvents] = useState<PublicEvent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const query = params ? new URLSearchParams(params).toString() : '';

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    api
      .get(query ? `/events?${query}` : '/events')
      .then((res) => {
        if (cancelled) return;
        const data = res.data?.data ?? res.data;
        setEvents(Array.isArray(data) ? (data as PublicEvent[]) : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setEvents([]);
        setError(err instanceof Error ? err : new Error('Failed to load events'));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  return { events, isLoading, error };
}
