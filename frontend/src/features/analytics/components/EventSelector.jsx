import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api } from '../../../lib/api';

const RECENT_EVENTS_KEY = 'eventiq_recent_events';
const MAX_RECENT_EVENTS = 3;

const ENDED_STATUSES = ['ended', 'completed', 'finished', 'archived', 'past', 'cancelled', 'canceled'];

/** An event is ended by status OR by its end time having passed. */
export const isEventEnded = (event, now = Date.now()) => {
  if (!event) return false;
  if (ENDED_STATUSES.includes(String(event.status || '').toLowerCase())) return true;
  const endsAt = event.ends_at ?? event.endsAt ?? event.end_datetime ?? event.endDatetime ?? event.end ?? null;
  if (!endsAt) return false;
  const endTime = new Date(endsAt).getTime();
  return Number.isFinite(endTime) && endTime <= now;
};

const normalizeStatus = (e) => {
  const s = String(e.raw_status || e.status || '').toLowerCase();
  if (s === 'pending_review' || s === 'pending') return 'pending_review';
  if (s === 'draft') return 'draft';
  if (s === 'flagged') return 'flagged';
  if (isEventEnded(e)) return 'ended';
  if (['active', 'live', 'published', 'ongoing', 'running'].includes(s)) return 'active';
  if (['upcoming', 'scheduled'].includes(s)) return 'upcoming';
  return 'unknown';
};

const normalizeEvent = (e) => ({
  id: e.id,
  name: e.name || e.title || `Event #${e.id}`,
  date: e.date || (e.starts_at ? String(e.starts_at).slice(0, 10) : e.start_datetime ? String(e.start_datetime).slice(0, 10) : ''),
  status: normalizeStatus(e),
});

const sortEvents = (list) => {
  const weight = { active: 0, upcoming: 1, pending_review: 2, draft: 3, flagged: 4, unknown: 5, ended: 6 };
  return [...list].sort((a, b) => {
    const byStatus = (weight[a.status] ?? 9) - (weight[b.status] ?? 9);
    if (byStatus !== 0) return byStatus;
    return String(a.date || '').localeCompare(String(b.date || ''));
  });
};

const getRecentEvents = () => {
  try {
    const stored = localStorage.getItem(RECENT_EVENTS_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
};

const addRecentEvent = (eventId) => {
  const recent = getRecentEvents().map(String);
  const filtered = recent.filter((id) => id !== String(eventId));
  const updated = [String(eventId), ...filtered].slice(0, MAX_RECENT_EVENTS);
  try {
    localStorage.setItem(RECENT_EVENTS_KEY, JSON.stringify(updated));
  } catch {
    // Recent list is a nicety; never block selection on storage.
  }
};

/**
 * Single-event selector for the check-in desk.
 *
 * Controlled by `selectedEventId` (the URL's ?eventId=): the selection
 * is derived from the prop on every render, so back/forward navigation
 * and tab links are always reflected. Selecting an event REPLACES the
 * selection and closes the dropdown — it never accumulates ids (the
 * old multi-select produced corrupt ?eventId=1,2 URLs and locked the
 * desk after 3 picks). onSelect receives one id string, or null when
 * cleared.
 */
const SingleEventSelector = ({
  compact = false,
  showLabel = true,
  selectedEventId,
  // Legacy prop name: tolerate it by taking the first id only.
  selectedEventIds: legacySelectedEventIds,
  onSelect,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [recentEventIds, setRecentEventIds] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [uncontrolledId, setUncontrolledId] = useState(null);

  const controlledRaw = selectedEventId !== undefined ? selectedEventId : legacySelectedEventIds;
  const isControlled = controlledRaw !== undefined;
  const selectedId = isControlled
    ? (controlledRaw == null || controlledRaw === ''
      ? null
      : String(controlledRaw).split(',')[0].trim() || null)
    : uncontrolledId;
  const selectedEvent = events.find((e) => String(e.id) === String(selectedId)) || null;

  useEffect(() => {
    let cancelled = false;
    const fetchEvents = async () => {
      setLoading(true);
      setError('');
      try {
        // Scoped door-staff events (own + assigned, private/draft
        // included) — the public list would hide assigned events.
        const response = await api.get('/venue/events', { params: { per_page: 100 } });
        const list = (response.data?.data || response.data || []).map(normalizeEvent);
        if (!cancelled) {
          setEvents(sortEvents(list));
          setRecentEventIds(getRecentEvents().map(String));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err?.response?.data?.message || 'Failed to load events.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchEvents();
    return () => { cancelled = true; };
  }, [reloadKey]);

  const applySelection = (id) => {
    const nextId = id == null ? null : String(id);
    if (!isControlled) setUncontrolledId(nextId);
    if (nextId) addRecentEvent(nextId);
    setIsOpen(false);
    if (onSelect) {
      onSelect(nextId);
      return;
    }
    const params = new URLSearchParams(location.search);
    if (nextId) params.set('eventId', nextId);
    else params.delete('eventId');
    params.delete('eventIds');
    const qs = params.toString();
    navigate(`${location.pathname}${qs ? `?${qs}` : ''}`);
  };

  // Clicking the selected event again clears it; any other event
  // replaces the selection. Either way the dropdown closes.
  const handleSelect = (eventId) => {
    applySelection(String(eventId) === String(selectedId) ? null : eventId);
  };

  const retry = () => setReloadKey((k) => k + 1);

  const getStatusColor = (status) => {
    switch (status) {
      case 'active': return 'bg-emerald-500';
      case 'pending_review': return 'bg-amber-500';
      case 'draft': return 'bg-slate-400';
      case 'flagged': return 'bg-orange-500';
      case 'upcoming': return 'bg-blue-500';
      case 'ended': return 'bg-slate-400';
      default: return 'bg-slate-300';
    }
  };

  const getStatusLabel = (status) => {
    switch (status) {
      case 'active': return 'Published';
      case 'pending_review': return 'Pending admin review';
      case 'draft': return 'Draft';
      case 'flagged': return 'Flagged';
      case 'upcoming': return 'Upcoming';
      case 'ended': return 'Ended';
      default: return '—';
    }
  };

  const buttonLabel = loading
    ? 'Loading events…'
    : error
      ? 'Events unavailable'
      : selectedEvent
        ? selectedEvent.name
        : selectedId
          ? 'Event not found'
          : 'Select Event';

  const renderEventRow = (event, { recent = false } = {}) => {
    const isSelected = String(event.id) === String(selectedId);
    return (
      <button
        key={`${recent ? 'recent-' : ''}${event.id}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        onClick={() => handleSelect(event.id)}
        className={`w-full flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors text-left ${
          isSelected ? 'bg-indigo-50' : ''
        }`}
      >
        {recent
          ? <span className="text-sm">🕐</span>
          : <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${getStatusColor(event.status)}`} />}
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-slate-800 truncate">{event.name}</div>
          <div className="text-xs text-slate-500">
            {[event.date, getStatusLabel(event.status)].filter(Boolean).join(' · ')}
          </div>
        </div>
        {isSelected && <span className="text-indigo-600 text-sm font-bold" aria-hidden="true">✓</span>}
      </button>
    );
  };

  if (compact) {
    return (
      <div className="relative">
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          onClick={() => setIsOpen((open) => !open)}
          className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-lg shadow-sm hover:bg-slate-50 transition-colors"
        >
          <span className={`w-2 h-2 rounded-full ${selectedEvent ? getStatusColor(selectedEvent.status) : 'bg-slate-300'}`} />
          <span className="text-sm font-medium text-slate-700 truncate max-w-[180px]">
            {buttonLabel}
          </span>
          <svg className={`w-4 h-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {isOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setIsOpen(false)} aria-hidden="true" />
            <div
              role="listbox"
              aria-label="Select event"
              id="event-selector-listbox"
              className="absolute right-0 z-20 mt-2 w-72 rounded-xl border border-slate-200 bg-white shadow-lg overflow-hidden"
              onKeyDown={(e) => {
                if (e.key === 'Escape') setIsOpen(false);
              }}
            >
              {loading && (
                <div className="p-4 text-sm text-slate-500" role="status">Loading events…</div>
              )}
              {!loading && error && (
                <div className="p-4 text-sm">
                  <p className="text-red-600">{error}</p>
                  <button
                    type="button"
                    onClick={retry}
                    className="mt-2 text-indigo-600 hover:text-indigo-800 text-xs font-semibold underline"
                  >
                    Retry
                  </button>
                </div>
              )}
              {!loading && !error && (
                <>
                  {selectedId && (
                    <button
                      type="button"
                      onClick={() => applySelection(null)}
                      className="w-full px-4 py-2.5 text-left text-sm font-medium text-slate-500 hover:bg-slate-50 border-b border-slate-100"
                    >
                      Clear selection (no event)
                    </button>
                  )}
                  {recentEventIds.length > 0 && (
                    <>
                      <div className="p-2 border-b border-slate-100">
                        <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider px-2">Recent</span>
                      </div>
                      <div>
                        {recentEventIds.map((eventId) => {
                          const event = events.find((e) => String(e.id) === eventId);
                          return event ? renderEventRow(event, { recent: true }) : null;
                        })}
                      </div>
                      <div className="border-t border-slate-100" />
                    </>
                  )}
                  <div className="p-2 border-b border-slate-100">
                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider px-2">All Events</span>
                  </div>
                  <div className="max-h-64 overflow-y-auto">
                    {events.length === 0 && (
                      <div className="p-4 text-sm text-slate-500">No events available.</div>
                    )}
                    {events.map((event) => renderEventRow(event))}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
      {showLabel && (
        <label htmlFor="event-selector-select" className="text-xs font-semibold text-slate-500 uppercase tracking-wider block mb-3">
          Current Event
        </label>
      )}
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <select
            id="event-selector-select"
            value={selectedEvent ? String(selectedEvent.id) : ''}
            onChange={(e) => applySelection(e.target.value || null)}
            disabled={loading || Boolean(error)}
            className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent disabled:bg-slate-50 disabled:text-slate-500"
          >
            {loading && <option value="">Loading events…</option>}
            {!loading && error && <option value="">Failed to load events</option>}
            {!loading && !error && (
              <>
                <option value="">Select event...</option>
                {events.map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.name} ({event.date}) — {getStatusLabel(event.status)}
                  </option>
                ))}
              </>
            )}
          </select>
        </div>
        {error && (
          <button
            type="button"
            onClick={retry}
            className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline"
          >
            Retry
          </button>
        )}
        {selectedEvent && !error && (
          <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
            selectedEvent.status === 'active' ? 'bg-emerald-100 text-emerald-700' :
            selectedEvent.status === 'upcoming' ? 'bg-amber-100 text-amber-700' :
            'bg-slate-100 text-slate-600'
          }`}>
            {getStatusLabel(selectedEvent.status)}
          </span>
        )}
      </div>
    </div>
  );
};


/**
 * Analytics comparison mode: pass `events` + `selectedEvents` +
 * `onSelectionChange` for checkbox multi-select (max 3 by default).
 * Without `events`, the check-in single-event selector above is used.
 */
const MultiEventSelector = ({ events = [], selectedEvents = [], onSelectionChange, maxSelectable = 3 }) => {
  const selectedIds = selectedEvents.map((e) => String(e?.id ?? e));
  const toggle = (event, checked) => {
    if (checked && selectedIds.length >= maxSelectable) return;
    const next = checked
      ? [...selectedEvents, event]
      : selectedEvents.filter((e) => String(e?.id ?? e) !== String(event.id));
    onSelectionChange?.(next);
  };
  return (
    <fieldset className="event-selector">
      <legend className="text-sm font-semibold text-slate-800">
        Select events to compare (max {maxSelectable})
      </legend>
      {events.length === 0 && <p className="text-sm text-slate-500">No events available.</p>}
      {events.map((event) => {
        const checked = selectedIds.includes(String(event.id));
        const disabled = !checked && selectedIds.length >= maxSelectable;
        return (
          <label key={event.id} className={`flex items-center gap-2 py-1 text-sm ${disabled ? 'opacity-50' : ''}`}>
            <input type="checkbox" checked={checked} disabled={disabled}
              onChange={(e) => toggle(event, e.target.checked)} />
            {event.title || event.name || `Event #${event.id}`}
          </label>
        );
      })}
      <p role="status" className="text-xs text-slate-500">{selectedIds.length}/{maxSelectable} selected</p>
    </fieldset>
  );
};

const EventSelector = (props) =>
  props.events !== undefined ? <MultiEventSelector {...props} /> : <SingleEventSelector {...props} />;

export default EventSelector;

