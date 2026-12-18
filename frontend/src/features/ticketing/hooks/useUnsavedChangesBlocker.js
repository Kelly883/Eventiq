import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';

/**
 * Reliable unsaved-changes guard.
 *
 * Requires a data router (createBrowserRouter / createMemoryRouter) —
 * useBlocker intercepts every router transition (link clicks, navigate(),
 * browser back AND forward) before it commits, unlike the old popstate
 * handler which raced React Router after navigation had already happened.
 * beforeunload covers refresh / tab close, which the router cannot see.
 *
 * `confirmLeave` is injectable for tests; defaults to window.confirm.
 * `shouldBlock` optionally narrows which transitions block (e.g. allow
 * opening a nested preview route that keeps the form mounted underneath);
 * it receives { currentLocation, nextLocation } and defaults to blocking
 * every pathname change.
 */
export function useUnsavedChangesBlocker(isDirty, confirmLeave, shouldBlock) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDirty &&
      currentLocation.pathname !== nextLocation.pathname &&
      (!shouldBlock || shouldBlock({ currentLocation, nextLocation })),
  );

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const confirm = confirmLeave || ((msg) => window.confirm(msg));
    if (confirm('You have unsaved changes. Leave without saving?')) {
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker, confirmLeave]);

  useEffect(() => {
    if (!isDirty) return undefined;
    const handler = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  return blocker;
}

export default useUnsavedChangesBlocker;
