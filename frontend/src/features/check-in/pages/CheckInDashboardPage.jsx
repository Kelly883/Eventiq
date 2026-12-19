import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckInStatsDisplay,
  CheckInQRScanner,
  CheckInSearchBar,
  CheckInNavigation,
  VenueDeskHeader,
} from '../components';
import { isEventEnded } from '../../analytics/components/EventSelector';
import { isValidEventId } from '../hooks/useVenueEvent';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';
import EventSelector from '../../analytics/components/EventSelector';
import { api } from '../../../lib/api';
import '../../../styles/shared-pages.css';

const CHECKIN_FIRST_VISIT_KEY = "eventiq-checkin-first-visit";

const CheckInDashboardPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const [eventDetails, setEventDetails] = useState(null);
  const [eventLoading, setEventLoading] = useState(false);
  const [eventError, setEventError] = useState('');
  const isOnline = useOfflineSyncStore((state) => state.isOnline);
  const queue = useOfflineSyncStore((state) => state.queue);
  const history = useOfflineSyncStore((state) => state.history);
  const isSyncing = useOfflineSyncStore((state) => state.isSyncing);
  const syncQueue = useOfflineSyncStore((state) => state.syncQueue);
  const loadOfflineQueue = useOfflineSyncStore((state) => state.loadOfflineQueue);
  const clearSyncedHistory = useOfflineSyncStore((state) => state.clearSyncedHistory);
  // Restore queued scans from encrypted IndexedDB (survives reload).
  useEffect(() => { loadOfflineQueue(); }, [loadOfflineQueue]);
  // First-visit onboarding: shown until staff dismiss it (not merely
  // until the page mounts), so a first shift actually sees it.
  const [showFirstTimeBanner, setShowFirstTimeBanner] = useState(() => {
    try {
      return !localStorage.getItem(CHECKIN_FIRST_VISIT_KEY);
    } catch {
      return false;
    }
  });
  const dismissFirstTimeBanner = () => {
    try {
      localStorage.setItem(CHECKIN_FIRST_VISIT_KEY, "true");
    } catch {
      // Storage unavailable: dismiss for this session anyway.
    }
    setShowFirstTimeBanner(false);
  };
  // Re-render clock so the ended guard closes the desk as soon as the
  // event's end time passes, even between polls.
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Fetch event details for ended-status check and surfacing deleted/missing
  // events. A 404 (deleted or mistyped event) must disable scanning with a
  // clear message — staff should never scan into an event that doesn't exist.
  const fetchEventDetails = useCallback((silent = false) => {
    if (!eventId) {
      setEventDetails(null);
      setEventLoading(false);
      setEventError('');
      return Promise.resolve();
    }
    if (!isValidEventId(eventId)) {
      // Malformed id (e.g. legacy corrupt "1,2"): not-found, no fetch.
      setEventDetails(null);
      setEventLoading(false);
      setEventError('Event not found — it may have been deleted or the ID is incorrect.');
      return Promise.resolve();
    }
    if (!silent) {
      setEventLoading(true);
      setEventError('');
      // Never validate scans against the previous event's details.
      setEventDetails(null);
    }
    // Scoped venue detail: assigned private/draft events load here,
    // where the public /events/{id} would 404 for door staff. Its
    // checked_in count is the stats source of truth.
    return api.get(`/venue/events/${eventId}`)
      .then((res) => setEventDetails(res.data?.data || res.data))
      .catch((err) => {
        if (silent) return; // keep last known stats on a failed refetch
        setEventDetails(null);
        const status = err?.response?.status;
        setEventError(
          status === 404
            ? `Event not found — it may have been deleted or the ID is incorrect.`
            : status === 403
              ? `Access denied — you do not have permission to view this event.`
              : 'Failed to load event details. Please try again.'
        );
      })
      .finally(() => { if (!silent) setEventLoading(false); });
  }, [eventId]);

  useEffect(() => { fetchEventDetails(); }, [fetchEventDetails]);

  // Poll while an event is open so the desk closes itself when the
  // event ends (status may never flip to 'ended' — ends_at passing is
  // what closes check-in) and counts stay fresh during a shift.
  useEffect(() => {
    if (!eventId || !isValidEventId(eventId)) return undefined;
    const timer = setInterval(() => {
      setNowTick(Date.now());
      fetchEventDetails(true);
    }, 30000);
    return () => clearInterval(timer);
  }, [eventId, fetchEventDetails]);

  const eventEnded = isEventEnded(eventDetails, nowTick);
  // Scanner stays locked until the selected event is validated
  // (loaded, accessible, not ended).
  const deskLocked = !eventId || eventLoading || Boolean(eventError) || !eventDetails || eventEnded;

  // Stats refetch after every scan verdict and whenever the offline
  // queue/history settles (a queued scan syncing later moves counts).
  const handleScanSettled = useCallback(() => { fetchEventDetails(true); }, [fetchEventDetails]);
  const settledCountsRef = useRef(null);
  useEffect(() => {
    const counts = `${queue.length}:${history.length}`;
    if (settledCountsRef.current === null) {
      settledCountsRef.current = counts;
      return;
    }
    if (settledCountsRef.current !== counts) {
      settledCountsRef.current = counts;
      fetchEventDetails(true);
    }
  }, [queue.length, history.length, fetchEventDetails]);

  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '1280px' }}>
        <VenueDeskHeader eventId={eventId} />

        {showFirstTimeBanner && (
          <div
            className="spa-card"
            style={{ padding: '16px', marginBottom: '24px', background: '#eef2ff', borderColor: '#c7d2fe' }}
            role="note"
            aria-label="Getting started with check-in"
          >
            <p style={{ fontSize: '14px', fontWeight: 800, color: '#3730a3' }}>
              First time on the check-in desk?
            </p>
            <ol style={{ fontSize: '13px', color: '#3730a3', margin: '8px 0 12px 18px', lineHeight: 1.6 }}>
              <li>Select your event above — scanning unlocks once it loads.</li>
              <li>Scan each attendee&apos;s QR code, or type their ticket code (e.g. TCK-1234).</li>
              <li>Only admit when the desk says <strong>Admitted</strong>. “Queued” means no server
                verdict yet — the attendee is not checked in until it syncs.</li>
              <li>Offline? Scans queue safely on this device and sync when connection returns.</li>
            </ol>
            <button
              type="button"
              onClick={dismissFirstTimeBanner}
              className="spa-btn"
              style={{ background: '#4f46e5', color: '#fff', fontSize: '12px', padding: '6px 16px' }}
            >
              Got it — start checking in
            </button>
          </div>
        )}

        {/* Connection Status Banner */}
        <div
          className="spa-card"
          style={{
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '12px',
            marginBottom: '32px',
            background: isOnline ? '#f0fdf4' : '#fffbeb',
            borderColor: isOnline ? '#bbf7d0' : '#fde68a',
            color: isOnline ? '#16a34a' : '#d97706',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ position: 'relative', display: 'inline-flex', width: '12px', height: '12px' }}>
              <span
                style={{
                  position: 'absolute',
                  display: 'inline-flex',
                  width: '100%',
                  height: '100%',
                  borderRadius: '50%',
                  opacity: 0.75,
                  background: isOnline ? '#16a34a' : '#d97706',
                  animation: 'spaPing 1.5s cubic-bezier(0, 0, 0.2, 1) infinite',
                }}
              />
              <span
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  width: '12px',
                  height: '12px',
                  borderRadius: '50%',
                  background: isOnline ? '#16a34a' : '#d97706',
                }}
              />
            </span>
            <div>
              <p style={{ fontSize: '14px', fontWeight: 800 }}>
                {isOnline ? 'Connection Status: Online Mode' : 'Connection Status: Offline Buffer Mode'}
              </p>
              <p style={{ fontSize: '12px', opacity: 0.85, marginTop: '2px' }}>
                {isOnline 
                  ? 'Real-time validations are synchronized instantly with the cloud backend.' 
                  : 'Scans are saved securely in local storage and will sync automatically upon reconnection.'}
              </p>
            </div>
          </div>
          
          {queue.length > 0 && isOnline && (
            <button
              onClick={syncQueue}
              disabled={isSyncing}
              className="spa-btn"
              style={{
                background: isSyncing ? '#94a3b8' : '#4f46e5',
                color: '#fff',
                fontSize: '12px',
                padding: '6px 16px',
              }}
            >
              {isSyncing ? (
                <>
                  <span
                    style={{
                      width: '12px',
                      height: '12px',
                      border: '2px solid #fff',
                      borderTopColor: 'transparent',
                      borderRadius: '50%',
                      animation: 'spaSpin 1s linear infinite',
                      display: 'inline-block',
                    }}
                  />
                  Syncing...
                </>
              ) : (
                <>🔄 Sync Now ({queue.length})</>
              )}
            </button>
          )}
        </div>

        {/* Dashboard Header */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '16px',
            marginBottom: '24px',
          }}
        >
          <div>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                color: '#4f46e5',
                background: '#eef2ff',
                padding: '4px 10px',
                borderRadius: '999px',
                border: '1px solid #c7d2fe',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                display: 'inline-block',
                marginBottom: '8px',
              }}
            >
              On-Site Venue Logistics
            </span>
            <h1 className="spa-page__title" style={{ fontSize: '1.875rem' }}>
              Ticket Check-In Desk
            </h1>
            <p className="spa-page__subtitle">
              Unified check-in desk — scan QR codes, search attendees, view stats, export records & audit history. Select your event to begin.
            </p>
          </div>
          <div style={{ flexShrink: 0 }}>
            <EventSelector
              compact
              selectedEventId={eventId}
              onSelect={(id) => setSearchParams(id ? { eventId: id } : {})}
            />
          </div>
        </div>

        {/* Sticky active event banner */}
        {eventId && !eventError && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 16px',
              background: '#eef2ff',
              border: '1px solid #c7d2fe',
              borderRadius: '12px',
              fontSize: '14px',
              color: '#3730a3',
              marginBottom: '24px',
            }}
          >
            <span
              style={{
                width: '8px',
                height: '8px',
                background: '#16a34a',
                borderRadius: '50%',
                animation: 'spaPulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
                display: 'inline-block',
              }}
            />
            <span style={{ fontWeight: 700 }}>
              {eventLoading ? 'Loading event...' : eventDetails?.name || eventDetails?.title || 'Selected event'}
            </span>
            <span style={{ color: '#6366f1' }}>·</span>
            <Link to="/check-in" style={{ color: '#4f46e5', textDecoration: 'underline', fontSize: '12px' }}>
              Clear
            </Link>
            <span
              style={{ marginLeft: '16px', color: '#6366f1', cursor: 'pointer', fontSize: '12px' }}
              title="Works offline - scans save locally and sync when back online"
            >
              ⓘ
            </span>
          </div>
        )}
        {!eventId && (
          <div
            style={{
              padding: '8px 16px',
              background: '#fffbeb',
              border: '1px solid #fde68a',
              borderRadius: '12px',
              fontSize: '14px',
              color: '#d97706',
              marginBottom: '24px',
            }}
          >
            No event selected — choose your event to unlock scanning, stats, search & exports.
          </div>
        )}

        {/* Event ended guard — derived from ends_at, not just status */}
        {eventDetails && eventEnded && (
          <div
            style={{
              padding: '16px',
              background: '#f1f5f9',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              fontSize: '14px',
              color: '#475569',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '24px',
            }}
          >
            <span>⚠️ {eventDetails.name || eventDetails.title || 'This event'} has ended — check-ins are closed.</span>
            <Link to="/events" style={{ color: '#4f46e5', fontSize: '12px', fontWeight: 500 }}>
              Browse events →
            </Link>
          </div>
        )}

        {/* Event missing / not found guard */}
        {eventError && (
          <div
            style={{
              padding: '16px',
              background: '#fef2f2',
              border: '1px solid #fecaca',
              borderRadius: '12px',
              fontSize: '14px',
              color: '#dc2626',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '24px',
            }}
            role="alert"
          >
            <span>⚠️ {eventError}</span>
            <Link
              to="/check-in"
              style={{ color: '#dc2626', textDecoration: 'underline', fontSize: '12px', fontWeight: 500, flexShrink: 0, marginLeft: '16px' }}
            >
              Choose a valid event →
            </Link>
          </div>
        )}

        <CheckInNavigation eventId={eventId} />

        {/* Metrics display */}
        <CheckInStatsDisplay
          total={eventDetails?.tickets_sold ?? eventDetails?.total_expected ?? 0}
          checkedIn={eventDetails?.checked_in ?? 0}
        />

        {/* Core Layout Grid — locked until the event is validated and open */}
        <div
          className="spa-grid"
          style={{
            gridTemplateColumns: '1fr',
            gap: '32px',
            marginTop: '32px',
            ...(window.innerWidth >= 1024 ? { gridTemplateColumns: '2fr 1fr' } : {}),
            ...(deskLocked ? { opacity: 0.5, pointerEvents: 'none' } : {}),
          }}
        >
          {/* Main scanner/manual input */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <CheckInQRScanner eventId={eventId ? Number(eventId) : null} onScanSettled={handleScanSettled} disabled={deskLocked} />
            <CheckInSearchBar eventId={eventId ? Number(eventId) : null} onScanSettled={handleScanSettled} disabled={deskLocked} />
          </div>

          {/* Sync logs and recent checks side panel */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            
            {/* Pending Sync Queue — offline scans awaiting upload */}
            <div
              className="spa-card"
              style={{ padding: '20px', borderColor: '#e2e8f0' }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '16px',
                  borderBottom: '1px solid #f8fafc',
                  paddingBottom: '12px',
                }}
              >
                <h3
                  style={{
                    fontWeight: 700,
                    color: '#333',
                    fontSize: '14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    margin: 0,
                  }}
                >
                  <span>📥 Queued Scans — Not Admitted Yet</span>
                  <span
                    className="spa-badge spa-badge--warning"
                  >
                    {queue.length} awaiting upload
                  </span>
                </h3>
                <span style={{ fontSize: '10px', color: '#94a3b8' }}>offline scans</span>
              </div>

              {queue.length === 0 ? (
                <div className="spa-empty" style={{ fontSize: '12px' }}>
                  No pending offline scans in queue
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '240px', overflowY: 'auto', paddingRight: '4px' }}>
                  {queue.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        padding: '12px',
                        background: '#fffbeb',
                        border: '1px solid #fef3c7',
                        borderRadius: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <span
                          style={{
                            fontFamily: 'monospace',
                            fontWeight: 700,
                            color: '#92400e',
                            display: 'block',
                          }}
                        >
                          {item.ticketCode}
                        </span>
                        <span style={{ fontSize: '10px', color: '#94a3b8' }}>
                          Scanned at {new Date(item.scannedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <span
                        className="spa-badge spa-badge--warning"
                        style={{ fontSize: '9px' }}
                      >
                        queued — not admitted
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recent Scans — admitted & rejected */}
            <div
              className="spa-card"
              style={{ padding: '20px', borderColor: '#e2e8f0' }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '16px',
                  borderBottom: '1px solid #f8fafc',
                  paddingBottom: '12px',
                }}
              >
                <h3 style={{ fontWeight: 700, color: '#333', fontSize: '14px', margin: 0 }}>
                  Recent Scans — admitted & rejected
                </h3>
                {history.length > 0 && (
                  <button
                    onClick={clearSyncedHistory}
                    style={{
                      fontSize: '10px',
                      color: '#94a3b8',
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    Clear Synced
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div className="spa-empty">
                  <span style={{ fontSize: '24px', display: 'block', marginBottom: '8px', filter: 'grayscale(100%)' }}>📋</span>
                  <p style={{ fontSize: '12px', color: '#94a3b8' }}>No tickets processed in this session</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '384px', overflowY: 'auto', paddingRight: '4px' }}>
                  {history.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        padding: '12px',
                        borderRadius: '12px',
                        border: '1px solid',
                        fontSize: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        background: item.status === 'synced' ? '#f8fafc' : '#fef2f2',
                        borderColor: item.status === 'synced' ? '#e2e8f0' : '#fecaca',
                        color: item.status === 'synced' ? '#333' : '#991b1b',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span
                          style={{
                            fontFamily: 'monospace',
                            fontWeight: 700,
                            color: '#333',
                          }}
                        >
                          {item.ticketCode}
                        </span>
                        <span
                          className={`spa-badge ${item.status === 'synced' ? 'spa-badge--success' : 'spa-badge--error'}`}
                        >
                          {item.status === 'synced' ? 'Admitted' : 'Not admitted'}
                        </span>
                      </div>
                      
                      {item.error && (
                        <p
                          style={{
                            fontSize: '10px',
                            color: '#dc2626',
                            fontWeight: 500,
                            background: '#fef2f2',
                            padding: '8px',
                            borderRadius: '8px',
                            border: '1px solid #fecaca',
                            margin: 0,
                          }}
                        >
                          ⚠️ {item.error}
                        </p>
                      )}

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: '9px',
                          color: '#94a3b8',
                        }}
                      >
                        <span>{new Date(item.scannedAt).toLocaleTimeString()}</span>
                        <span>Event ID: {item.eventId}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        </div>

      </div>
    </div>
  );
};

export default CheckInDashboardPage;
