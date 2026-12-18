import { useEffect, useState } from 'react';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Saved accessibility preference (data-reduced-motion on <html>) wins
    // alongside the OS setting.
    const prefReduced = () => document.documentElement?.dataset.reducedMotion === 'true';
    setReduced(mediaQuery.matches || prefReduced());

    const handler = (event: MediaQueryListEvent) => {
      setReduced(event.matches || prefReduced());
    };
    const prefHandler = () => setReduced(mediaQuery.matches || prefReduced());

    mediaQuery.addEventListener('change', handler);
    window.addEventListener('eventiq:accessibility-changed', prefHandler);
    return () => {
      mediaQuery.removeEventListener('change', handler);
      window.removeEventListener('eventiq:accessibility-changed', prefHandler);
    };
  }, []);

  return reduced;
}