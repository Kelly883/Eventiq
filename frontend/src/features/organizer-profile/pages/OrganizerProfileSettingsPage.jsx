import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { toast } from '../../../lib/toast';
import { organizerService, organizerApiError } from '../services/organizerService';
import '../../../styles/shared-pages.css';

const TOGGLES = [
  {
    name: 'isPublic',
    label: 'Public profile',
    help: 'When off, your profile page and event list return “not found” to everyone except you.',
  },
  {
    name: 'emailPublic',
    label: 'Show email publicly',
    help: 'Your contact email appears on your public profile.',
  },
  {
    name: 'phonePublic',
    label: 'Show phone publicly',
    help: 'Your contact phone appears on your public profile.',
  },
  {
    name: 'hideSocialLinks',
    label: 'Hide social links',
    help: 'Social links are removed from your public profile.',
  },
  {
    name: 'hideBrandingColors',
    label: 'Hide branding colors',
    help: 'Brand colors are removed from your public profile.',
  },
];

const OrganizerProfileSettingsPage = () => {
  const { organizerId } = useAuthContext();
  const navigate = useNavigate();
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [auditLogs, setAuditLogs] = useState(null);
  const [auditError, setAuditError] = useState(null);

  const openAudit = async () => {
    setAuditOpen((open) => !open);
    if (auditLogs !== null) return;
    setAuditError(null);
    try {
      setAuditLogs(await organizerService.getProfileAuditLog());
    } catch (err) {
      // Keep auditLogs null so reopening retries instead of trapping
      // the error forever.
      setAuditError(organizerApiError(err, 'Could not load profile change history.'));
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await organizerService.getProfileSettings();
        if (cancelled) return;
        setSettings(data);
        setSaved(data);
      } catch (err) {
        if (cancelled) return;
        if (err?.response?.status === 401) {
          navigate('/login');
        } else if (err?.response?.status === 404) {
          setNotSetUp(true);
        } else {
          setLoadError(organizerApiError(err, 'Could not load your profile settings.'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [navigate]);

  const dirty = settings && saved && JSON.stringify(settings) !== JSON.stringify(saved);

  const setToggle = (name, checked) => {
    setSettings((prev) => ({ ...prev, [name]: checked }));
  };

  const setTicketSales = (checked) => {
    setSettings((prev) => ({
      ...prev,
      notificationPreferences: { ...(prev.notificationPreferences || {}), ticketSales: checked },
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        isPublic: settings.isPublic,
        emailPublic: settings.emailPublic,
        phonePublic: settings.phonePublic,
        hideSocialLinks: settings.hideSocialLinks,
        hideBrandingColors: settings.hideBrandingColors,
        notificationPreferences: {
          ticketSales: settings.notificationPreferences?.ticketSales ?? true,
        },
      };
      const updated = await organizerService.updateProfileSettings(payload);
      setSettings(updated);
      setSaved(updated);
      toast.success('Profile settings saved.');
    } catch (err) {
      // PRD 306: failed save reverts toggles to the saved state.
      setSettings(saved);
      toast.error(organizerApiError(err, 'Could not save settings. Check your connection and try again.'));
    } finally {
      setSaving(false);
    }
  };

  // PRD 306: profile-only deletion with typed confirmation. Failure
  // (incl. 409 blockers) keeps the dialog and button available.
  const handleDeleteProfile = async () => {
    if (deleteConfirm !== 'DELETE' || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await organizerService.deleteProfile(deleteConfirm);
      toast.success('Your organizer profile has been deleted.');
      navigate('/dashboard');
    } catch (err) {
      const blockers = err?.response?.data?.blockers;
      const serverMessage = err?.response?.data?.message;
      setDeleteError(
        err?.response?.status === 409 && serverMessage
          ? serverMessage
          : organizerApiError(err, 'Could not delete your organizer profile. Please try again.'),
      );
      if (blockers) setDeleteConfirm('');
    } finally {
      setDeleting(false);
    }
  };

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
      <div>
        <Link to="/my/profile" style={{ fontSize: '14px', fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>← My profile</Link>
        <h1 className="spa-page__title" style={{ fontSize: '1.875rem', marginTop: '8px' }}>Organizer profile settings</h1>
      </div>
      {organizerId && (
        <Link to={`/o/${organizerId}`} style={{ fontSize: '14px', fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>
          View public profile →
        </Link>
      )}
    </div>
  );

  if (loading) {
    return (
      <div className="spa-page"><div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}<p role="status">Loading your settings…</p>
      </div></div>
    );
  }

  if (notSetUp) {
    return (
      <div className="spa-page"><div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          <h2>Organizer profile not set up yet</h2>
          <p>Your account has the organizer role, but no organizer profile exists yet, so there are no settings to change. Finish organizer setup first.</p>
          <Link to="/dashboard/become-organizer" style={{ fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>Finish organizer setup →</Link>
        </div>
      </div></div>
    );
  }

  if (loadError || !settings) {
    return (
      <div className="spa-page"><div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          <p role="alert">{loadError || 'Could not load your profile settings.'}</p>
          <button type="button" className="spa-btn spa-btn--primary" style={{ background: '#4f46e5', color: '#fff' }} onClick={() => window.location.reload()}>Retry</button>
        </div>
      </div></div>
    );
  }

  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          <form onSubmit={handleSubmit}>
            <h2 style={{ marginTop: 0 }}>Visibility</h2>
            {TOGGLES.map(({ name, label, help }) => (
              <div key={name} className="spa-field" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: '10px', marginBottom: '14px' }}>
                <input
                  id={name}
                  type="checkbox"
                  checked={Boolean(settings[name])}
                  onChange={(e) => setToggle(name, e.target.checked)}
                  style={{ width: '20px', height: '20px', marginTop: '2px', flexShrink: 0 }}
                />
                <label htmlFor={name} style={{ marginBottom: 0 }}>
                  {label}
                  <span style={{ display: 'block', fontSize: '13px', color: '#64748b', fontWeight: 400 }}>{help}</span>
                </label>
              </div>
            ))}

            <hr style={{ border: 'none', borderTop: '1px solid #E3E4E6', margin: '20px 0' }} />
            <h2>Notifications</h2>
            <div className="spa-field" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: '10px', marginBottom: '14px' }}>
              <input
                id="ticketSales"
                type="checkbox"
                checked={settings.notificationPreferences?.ticketSales ?? true}
                onChange={(e) => setTicketSales(e.target.checked)}
                style={{ width: '20px', height: '20px', marginTop: '2px', flexShrink: 0 }}
              />
              <label htmlFor="ticketSales" style={{ marginBottom: 0 }}>
                Ticket sale notifications
                <span style={{ display: 'block', fontSize: '13px', color: '#64748b', fontWeight: 400 }}>
                  Notify me when a payment for one of my events succeeds.
                </span>
              </label>
            </div>

            <hr style={{ border: 'none', borderTop: '1px solid #E3E4E6', margin: '20px 0' }} />
            <h2>Your activity</h2>
            <p style={{ fontSize: '14px', color: '#334155' }}>
              Profile status: <strong>{settings.isPublic ? 'Public' : 'Private'}</strong>
              {settings.verificationStatus && (
                <>{' · '}Verification: <strong>{settings.verificationStatus}</strong></>
              )}
              {settings.memberSince && (
                <>{' · '}Member since:{' '}
                  <strong>{new Date(settings.memberSince).toLocaleDateString()}</strong></>
              )}
              <br />
              Total events created: <strong>{settings.totalEventsCreated ?? 0}</strong>
              {' · '}
              Total tickets sold: <strong>{settings.totalTicketsSold ?? 0}</strong>
            </p>
            <p style={{ fontSize: '14px', marginTop: '8px' }}>
              <Link to="/organizer/profile/edit" style={{ color: '#4f46e5', fontWeight: 600, display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>
                Edit profile →
              </Link>
            </p>

            <hr style={{ border: 'none', borderTop: '1px solid #E3E4E6', margin: '20px 0' }} />
            <button type="button" aria-expanded={auditOpen} onClick={() => void openAudit()}
              style={{ fontSize: '15px', fontWeight: 600, background: 'none', border: 'none', cursor: 'pointer', padding: 0, minHeight: '44px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span aria-hidden="true">{auditOpen ? '▾' : '▸'}</span> Profile change history
            </button>
            {auditOpen && (
              auditError ? (
                <p role="alert" style={{ fontSize: '14px', color: '#b91c1c' }}>{auditError}</p>
              ) : auditLogs === null ? (
                <p style={{ fontSize: '14px', color: '#64748b' }}>Loading history…</p>
              ) : auditLogs.length === 0 ? (
                <p style={{ fontSize: '14px', color: '#64748b' }}>No changes yet.</p>
              ) : (
                <ul style={{ fontSize: '14px', color: '#334155', paddingLeft: '18px', overflowWrap: 'anywhere' }}>
                  {auditLogs.map((log) => (
                    <li key={log.id}>
                      {log.action}
                      {(log.created_at || log.createdAt)
                        ? ` · ${new Date(log.created_at || log.createdAt).toLocaleString()}` : ''}
                    </li>
                  ))}
                </ul>
              )
            )}

            <hr style={{ border: 'none', borderTop: '1px solid #E3E4E6', margin: '20px 0' }} />
            <div role="alert" style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: '12px', padding: '16px' }}>
              <h2 style={{ marginTop: 0, color: '#991b1b' }}>Delete organizer profile</h2>
              <p style={{ fontSize: '14px', color: '#7f1d1d' }}>
                <strong>Warning:</strong> deleting your organizer profile removes your
                public page and organizer access. Your account stays active as an
                attendee. Deletion is refused while you have published upcoming events
                or payouts still pending settlement, so tickets and money are never
                orphaned. Records the platform must legally retain (such as completed
                transactions) are kept. This cannot be undone. If you only want to hide
                your profile, turn off “Public profile” above instead.
              </p>
              {!deleteOpen ? (
                <button type="button" onClick={() => { setDeleteOpen(true); setDeleteError(null); }}
                  style={{ display: 'inline-flex', alignItems: 'center', minHeight: '44px', marginTop: '8px', padding: '8px 16px', borderRadius: '8px', background: '#dc2626', color: '#fff', fontWeight: 600, fontSize: '14px', border: 'none', cursor: 'pointer' }}>
                  Delete my organizer profile…
                </button>
              ) : (
                <div role="dialog" aria-label="Confirm organizer profile deletion" style={{ marginTop: '12px' }}>
                  <label htmlFor="delete-profile-confirm" style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#7f1d1d' }}>
                    Type DELETE to confirm
                  </label>
                  <input
                    id="delete-profile-confirm"
                    type="text"
                    value={deleteConfirm}
                    onChange={(e) => setDeleteConfirm(e.target.value)}
                    autoComplete="off"
                    style={{ marginTop: '6px', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fca5a5', fontSize: '16px', minHeight: '44px', maxWidth: '100%', boxSizing: 'border-box' }}
                  />
                  {deleteError && (
                    <p role="alert" style={{ fontSize: '14px', color: '#b91c1c', marginTop: '8px' }}>{deleteError}</p>
                  )}
                  <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
                    <button type="button" disabled={deleteConfirm !== 'DELETE' || deleting}
                      onClick={() => void handleDeleteProfile()}
                      style={{ minHeight: '44px', padding: '8px 16px', borderRadius: '8px', background: '#dc2626', color: '#fff', fontWeight: 600, fontSize: '14px', border: 'none', cursor: deleteConfirm === 'DELETE' && !deleting ? 'pointer' : 'not-allowed', opacity: deleteConfirm === 'DELETE' && !deleting ? 1 : 0.5 }}>
                      {deleting ? 'Deleting…' : 'Permanently delete profile'}
                    </button>
                    <button type="button" disabled={deleting}
                      onClick={() => { setDeleteOpen(false); setDeleteConfirm(''); setDeleteError(null); }}
                      style={{ minHeight: '44px', padding: '8px 16px', borderRadius: '8px', background: '#fff', color: '#334155', fontWeight: 600, fontSize: '14px', border: '1px solid #cbd5e1', cursor: 'pointer' }}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              <p style={{ fontSize: '13px', marginTop: '12px' }}>
                Want to remove your whole account instead?{' '}
                <Link to="/settings/account" style={{ color: '#b91c1c', fontWeight: 600, display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>
                  Delete my account and profile…
                </Link>
              </p>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '16px', flexWrap: 'wrap' }}>
              {dirty && <span style={{ fontSize: '13px', color: '#b45309', marginRight: 'auto' }}>Unsaved changes</span>}
              <button type="button" disabled={!dirty || saving} onClick={() => setSettings(saved)} className="spa-btn spa-btn--secondary">
                Discard changes
              </button>
              <button type="submit" disabled={saving || !dirty} className="spa-btn spa-btn--primary" style={{ background: '#4f46e5', color: '#fff' }}>
                {saving ? 'Saving…' : 'Save settings'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

export default OrganizerProfileSettingsPage;
