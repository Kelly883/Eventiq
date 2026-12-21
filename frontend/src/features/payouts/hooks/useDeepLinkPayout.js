import { useEffect, useState } from 'react';

/**
 * PRD 265: deep links (/organizer/payouts/:payoutId,
 * /admin/settlements/:settlementId) fetch that payout by id instead
 * of only expanding it when it happens to be on the current list
 * page. The backend enforces ownership/admin and answers 404 for
 * foreign or missing ids (anti-enumeration), which surfaces here as
 * deepLinkError so the page can say "not found" honestly.
 */
export function useDeepLinkPayout(id, fetcher) {
  const [deepLinkPayout, setDeepLinkPayout] = useState(null);
  const [deepLinkError, setDeepLinkError] = useState(null);
  const [deepLinkLoading, setDeepLinkLoading] = useState(false);

  useEffect(() => {
    if (!id) {
      setDeepLinkPayout(null);
      setDeepLinkError(null);
      setDeepLinkLoading(false);
      return undefined;
    }
    let cancelled = false;
    setDeepLinkLoading(true);
    setDeepLinkError(null);
    fetcher(id)
      .then((payout) => {
        if (cancelled) return;
        setDeepLinkPayout(payout ?? null);
        if (!payout) setDeepLinkError('not-found');
      })
      .catch((err) => {
        if (cancelled) return;
        setDeepLinkPayout(null);
        setDeepLinkError(err?.response?.status === 404 ? 'not-found' : 'failed');
      })
      .finally(() => {
        if (!cancelled) setDeepLinkLoading(false);
      });
    return () => { cancelled = true; };
    // fetcher is a stable service method reference at call sites.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return { deepLinkPayout, deepLinkError, deepLinkLoading };
}

/** Prepend the deep-linked payout when the current page lacks it. */
export function withDeepLinkPayout(rows, deepLinkPayout) {
  if (!deepLinkPayout) return rows;
  if (rows.some((p) => String(p.id) === String(deepLinkPayout.id))) return rows;
  return [deepLinkPayout, ...rows];
}
