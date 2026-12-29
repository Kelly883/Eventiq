import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { toast } from '../../../lib/toast';
import { organizerService, organizerApiError } from '../services/organizerService';
import { useUnsavedChangesBlocker } from '../../ticketing/hooks/useUnsavedChangesBlocker';
import '../../../styles/shared-pages.css';

const EMPTY_FORM = {
  displayName: '',
  bio: '',
  avatarUrl: '',
  email: '',
  phone: '',
  website: '',
  twitter: '',
  instagram: '',
  linkedin: '',
  youtube: '',
  primaryColor: '',
  accentColor: '',
  timezone: '',
  currency: '',
  country: '',
};

function profileToForm(profile) {
  return {
    displayName: profile.displayName || '',
    bio: profile.bio || '',
    avatarUrl: profile.avatarUrl || '',
    email: profile.email || '',
    phone: profile.phone || '',
    website: profile.website || '',
    twitter: profile.socialLinks?.twitter || '',
    instagram: profile.socialLinks?.instagram || '',
    linkedin: profile.socialLinks?.linkedin || '',
    youtube: profile.socialLinks?.youtube || '',
    primaryColor: profile.brandingColors?.primaryColor || '',
    accentColor: profile.brandingColors?.accentColor || '',
    timezone: profile.timezone || '',
    currency: profile.currency || '',
    country: profile.country || '',
  };
}

const OrganizerProfileEditPage = () => {
  const { organizerId } = useAuthContext();
  const navigate = useNavigate();
  const [form, setForm] = useState(EMPTY_FORM);
  const [savedForm, setSavedForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const profile = await organizerService.getProfile();
        if (cancelled) return;
        const next = profileToForm(profile || {});
        setForm(next);
        setSavedForm(next);
      } catch (err) {
        if (cancelled) return;
        if (err?.response?.status === 401) {
          navigate('/login');
        } else if (err?.response?.status === 404) {
          setNotSetUp(true);
        } else {
          setLoadError(organizerApiError(err, 'Could not load your organizer profile.'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [navigate]);

  const dirty = JSON.stringify(form) !== JSON.stringify(savedForm);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // Warn before leaving with unsaved edits (router + beforeunload).
  useUnsavedChangesBlocker(dirty && !saving);

  const handleAvatarFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast.error('Avatar must be a JPEG, PNG or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Avatar must be 5MB or smaller.');
      return;
    }
    setUploadingAvatar(true);
    try {
      const avatarUrl = await organizerService.uploadAvatar(file);
      if (avatarUrl) {
        // Upload persists immediately server-side; keep form + saved
        // state in step so it doesn't read as an unsaved change.
        setForm((prev) => ({ ...prev, avatarUrl }));
        setSavedForm((prev) => ({ ...prev, avatarUrl }));
        toast.success('Avatar updated.');
      }
    } catch (err) {
      toast.error(organizerApiError(err, 'Avatar upload failed.'));
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setFieldErrors((prev) => ({ ...prev, [name]: '' }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    // PRD 306: inline validation highlights the field, no submit.
    if (!form.displayName.trim()) {
      setFieldErrors({ displayName: 'Display name is required.' });
      return;
    }
    setFieldErrors({});
    setSaveError(null);
    setSaving(true);
    try {
      const payload = {
        displayName: form.displayName.trim(),
        bio: form.bio || null,
        avatarUrl: form.avatarUrl || null,
        email: form.email || null,
        phone: form.phone || null,
        website: form.website || null,
        socialLinks: {
          twitter: form.twitter || null,
          instagram: form.instagram || null,
          linkedin: form.linkedin || null,
          youtube: form.youtube || null,
        },
        brandingColors: {
          primaryColor: form.primaryColor || null,
          accentColor: form.accentColor || null,
        },
        timezone: form.timezone || null,
        currency: form.currency ? form.currency.toUpperCase() : null,
        country: form.country ? form.country.toUpperCase() : null,
      };
      const updated = await organizerService.updateProfile(payload);
      const next = profileToForm(updated || {});
      setForm(next);
      setSavedForm(next);
      toast.success('Profile saved.');
      // PRD 250: saving returns to the public profile so the organizer
      // sees exactly what attendees see. Still inside `saving`, so the
      // unsaved-changes blocker does not intercept this navigation.
      if (organizerId) navigate(`/o/${organizerId}`);
    } catch (err) {
      const serverErrors = err?.response?.data?.errors;
      if (err?.response?.status === 422 && serverErrors) {
        // PRD 306: map server validation onto the invalid fields inline.
        const mapped = {};
        Object.entries(serverErrors).forEach(([key, messages]) => {
          // Backend keys are nested (socialLinks.twitter,
          // brandingColors.primaryColor); fields look up the leaf name.
          const leaf = key.split('.').pop();
          const fieldName = leaf === 'display_name' ? 'displayName' : leaf;
          mapped[fieldName] = Array.isArray(messages) ? messages[0] : messages;
        });
        setFieldErrors(mapped);
      } else {
        // PRD 306: dismissible banner with Retry; form data is kept.
        setSaveError(organizerApiError(err, 'Failed to save profile. Your changes were not saved.'));
      }
      toast.error(organizerApiError(err, 'Failed to save profile. Your changes were not saved.'));
    } finally {
      setSaving(false);
    }
  };

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
      <div>
        <Link to="/my/profile" style={{ fontSize: '14px', fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>← My profile</Link>
        <h1 className="spa-page__title" style={{ fontSize: '1.875rem', marginTop: '8px' }}>Edit organizer profile</h1>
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
        {header}<p>Loading your profile…</p>
      </div></div>
    );
  }

  if (notSetUp) {
    return (
      <div className="spa-page"><div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          <h2>Organizer profile not set up yet</h2>
          <p>Your account has the organizer role, but no organizer profile exists yet, so there is nothing to edit. Finish organizer setup first, then come back here to edit your public details.</p>
          <Link to="/dashboard/become-organizer" style={{ fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>Finish organizer setup →</Link>
        </div>
      </div></div>
    );
  }

  if (loadError) {
    return (
      <div className="spa-page"><div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          <p role="alert">{loadError}</p>
          <button type="button" className="spa-btn spa-btn--primary" style={{ background: '#4f46e5', color: '#fff' }} onClick={() => window.location.reload()}>Retry</button>{' '}
          <Link to="/my/profile" style={{ fontWeight: 600, color: '#4f46e5', display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>Back to my profile</Link>
        </div>
      </div></div>
    );
  }

  const field = (name, label, props = {}) => (
    <div className="spa-field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        value={form[name]}
        onChange={handleInputChange}
        className="spa-input"
        aria-invalid={fieldErrors[name] ? 'true' : undefined}
        {...props}
      />
      {fieldErrors[name] && (
        <p role="alert" style={{ fontSize: '13px', color: '#b91c1c', marginTop: '4px' }}>{fieldErrors[name]}</p>
      )}
    </div>
  );

  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '768px' }}>
        {header}
        <div className="spa-card spa-card--padded">
          {saveError && (
            <div role="alert" style={{ marginBottom: '16px', padding: '12px', border: '1px solid #fecaca', borderRadius: '8px', background: '#fef2f2', color: '#b91c1c', fontSize: '14px' }}>
              <span>{saveError}</span>{' '}
              <button type="button" className="spa-btn spa-btn--primary" style={{ background: '#4f46e5', color: '#fff' }} onClick={() => handleSubmit({ preventDefault: () => {} })}>Retry</button>{' '}
              <button type="button" className="spa-btn spa-btn--secondary" onClick={() => setSaveError(null)}>Dismiss</button>
            </div>
          )}
          <form onSubmit={handleSubmit} noValidate>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 [&>*]:min-w-0">
              {field('displayName', 'Display name', { required: true, maxLength: 255 })}
              <div className="spa-field">
                <label htmlFor="bio">Bio</label>
                <textarea id="bio" name="bio" value={form.bio} onChange={handleInputChange} className="spa-input" style={{ height: '96px', resize: 'vertical' }} rows={3} maxLength={500} aria-invalid={fieldErrors.bio ? 'true' : undefined} />
                {fieldErrors.bio && (
                  <p role="alert" style={{ fontSize: '13px', color: '#b91c1c', marginTop: '4px' }}>{fieldErrors.bio}</p>
                )}
                <span style={{ fontSize: '12px', color: '#64748b' }}>{form.bio.length}/500</span>
              </div>
              <div className="spa-field">
                <label htmlFor="avatarFile">Avatar image</label>
                {form.avatarUrl && (
                  <img src={form.avatarUrl} alt="Current avatar"
                    style={{ width: '64px', height: '64px', borderRadius: '50%', objectFit: 'cover', marginBottom: '8px' }} />
                )}
                <input id="avatarFile" type="file" accept="image/jpeg,image/png,image/webp"
                  onChange={handleAvatarFile} disabled={uploadingAvatar} className="spa-input" />
                <span style={{ fontSize: '12px', color: '#64748b' }}>
                  {uploadingAvatar ? 'Uploading…' : 'JPEG/PNG/WebP, max 5MB. Uploads immediately.'}
                </span>
                {uploadingAvatar && (
                  <div role="progressbar" aria-label="Uploading avatar" aria-busy="true" style={{ marginTop: '8px', height: '6px', borderRadius: '3px', background: '#e2e8f0', overflow: 'hidden' }}>
                    <div style={{ width: '50%', height: '100%', background: '#4f46e5' }} />
                  </div>
                )}
              </div>
              {field('email', 'Email', { type: 'email' })}
              {field('phone', 'Phone')}
              {field('website', 'Website', { type: 'url', placeholder: 'https://…' })}
              {field('twitter', 'Twitter / X URL', { type: 'url' })}
              {field('instagram', 'Instagram URL', { type: 'url' })}
              {field('linkedin', 'LinkedIn URL', { type: 'url' })}
              {field('youtube', 'YouTube URL', { type: 'url' })}
              <div className="spa-field">
                <label htmlFor="primaryColor">Brand primary color</label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input id="primaryColor" name="primaryColor" type="color"
                    value={/^#[0-9a-f]{6}$/i.test(form.primaryColor) ? form.primaryColor : '#4f46e5'}
                    onChange={handleInputChange} style={{ width: '48px', height: '44px', flexShrink: 0 }} />
                  <input aria-label="Brand primary color hex" name="primaryColor"
                    value={form.primaryColor} onChange={handleInputChange}
                    placeholder="#4F46E5" className="spa-input" style={{ minWidth: 0, flex: 1 }} />
                </div>
              </div>
              <div className="spa-field">
                <label htmlFor="accentColor">Brand accent color</label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input id="accentColor" name="accentColor" type="color"
                    value={/^#[0-9a-f]{6}$/i.test(form.accentColor) ? form.accentColor : '#f59e0b'}
                    onChange={handleInputChange} style={{ width: '48px', height: '44px', flexShrink: 0 }} />
                  <input aria-label="Brand accent color hex" name="accentColor"
                    value={form.accentColor} onChange={handleInputChange}
                    placeholder="#F59E0B" className="spa-input" style={{ minWidth: 0, flex: 1 }} />
                </div>
              </div>
              <div aria-label="Branding preview" style={{
                gridColumn: '1 / -1', borderRadius: '8px', padding: '12px 16px',
                borderTop: `6px solid ${/^#[0-9a-f]{6}$/i.test(form.primaryColor) ? form.primaryColor : '#e2e8f0'}`,
                background: '#f8fafc',
              }}>
                <strong style={{ overflowWrap: 'anywhere' }}>{form.displayName || 'Your organizer name'}</strong>
                <span style={{
                  marginLeft: '12px', padding: '4px 10px', borderRadius: '6px', color: '#fff',
                  background: /^#[0-9a-f]{6}$/i.test(form.accentColor) ? form.accentColor : '#4f46e5',
                  fontSize: '13px', fontWeight: 600,
                }}>Share profile</span>
              </div>
              {field('timezone', 'Timezone', { placeholder: 'Africa/Lagos' })}
              {field('currency', 'Currency (3-letter code)', { maxLength: 3, placeholder: 'NGN' })}
              {field('country', 'Country (2-letter code)', { maxLength: 2, placeholder: 'NG' })}
            </div>
            <p style={{ fontSize: '13px', color: '#64748b', marginTop: '16px' }}>
              Visibility and notification choices live in{' '}
              <Link to="/organizer/profile/settings" style={{ color: '#4f46e5', fontWeight: 600, display: 'inline-flex', alignItems: 'center', minHeight: '44px' }}>Profile settings</Link>.
              Verification status and commission rate are managed by EventIQ and cannot be edited here.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '16px', flexWrap: 'wrap' }}>
              {dirty && <span style={{ fontSize: '13px', color: '#b45309', marginRight: 'auto' }}>Unsaved changes</span>}
              <button type="button" disabled={!dirty || saving} onClick={() => setForm(savedForm)} className="spa-btn spa-btn--secondary">
                Discard changes
              </button>
              <button type="submit" disabled={saving || !dirty} className="spa-btn spa-btn--primary" style={{ background: '#4f46e5', color: '#fff' }}>
                {saving ? 'Saving…' : 'Save profile'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};

export default OrganizerProfileEditPage;
