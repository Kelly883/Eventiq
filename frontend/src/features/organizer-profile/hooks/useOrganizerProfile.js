import { useCallback, useEffect, useRef, useState } from 'react';
import { organizerService, organizerApiError } from '../services/organizerService';

/**
 * Current user's own organizer profile state (GET /organizers/me).
 *
 * Real state manager (step 220) replacing the former placeholder that
 * always returned {profile: null, loading: false}: loads on mount,
 * exposes update/avatar/settings actions that keep local state in step
 * with the server response, and clears on unmount or explicit clear()
 * (logout). A 404 means "organizer role but no profile row yet" and is
 * reported as notSetUp, not an error. Stale responses are dropped via a
 * sequence guard so a slow load cannot overwrite a newer update.
 */
export const useOrganizerProfile = ({ autoLoad = true } = {}) => {
  const [profile, setProfile] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(autoLoad);
  const [error, setError] = useState(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const seqRef = useRef(0);

  const loadProfile = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await organizerService.getProfile();
      if (seq !== seqRef.current) return null;
      setProfile(data);
      setNotSetUp(false);
      return data;
    } catch (err) {
      if (seq !== seqRef.current) return null;
      if (err?.response?.status === 404) {
        setProfile(null);
        setNotSetUp(true);
      } else {
        setError(organizerApiError(err, 'Could not load your organizer profile.'));
      }
      return null;
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  const updateProfile = useCallback(async (payload) => {
    const updated = await organizerService.updateProfile(payload);
    seqRef.current += 1;
    setProfile(updated);
    setNotSetUp(false);
    return updated;
  }, []);

  const uploadAvatar = useCallback(async (file) => {
    const avatarUrl = await organizerService.uploadAvatar(file);
    if (avatarUrl) {
      setProfile((prev) => (prev ? { ...prev, avatarUrl } : prev));
    }
    return avatarUrl;
  }, []);

  const loadSettings = useCallback(async () => {
    const data = await organizerService.getProfileSettings();
    setSettings(data);
    return data;
  }, []);

  const updateSettings = useCallback(async (payload) => {
    const updated = await organizerService.updateProfileSettings(payload);
    setSettings(updated);
    return updated;
  }, []);

  const clear = useCallback(() => {
    seqRef.current += 1;
    setProfile(null);
    setSettings(null);
    setError(null);
    setNotSetUp(false);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (autoLoad) void loadProfile();
    return () => {
      // Drop in-flight responses after unmount (logout/navigation).
      seqRef.current += 1;
    };
  }, [autoLoad, loadProfile]);

  return {
    profile,
    settings,
    loading,
    error,
    notSetUp,
    loadProfile,
    updateProfile,
    uploadAvatar,
    loadSettings,
    updateSettings,
    clear,
  };
};

export default useOrganizerProfile;
