import { QueryClient } from '@tanstack/react-query';

export const queryCacheProfiles = {
  critical: {
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
  },
  standard: {
    staleTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
  },
  analytics: {
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  },
} as const;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // PRD step 42: default staleTime is 30s (real-time requirement).
      // Longer tiered profiles remain opt-in per query/key below.
      staleTime: queryCacheProfiles.critical.staleTime,
      gcTime: 5 * 60 * 1000, // 5 minutes
      // Never retry auth failures: a 401 means the session is gone
      // (retrying just replays a dead bearer and delays the expiry
      // redirect), and a 403 will not become permitted by retrying.
      retry: (failureCount, error) => {
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        if (status === 401 || status === 403) return false;
        return failureCount < 3;
      },
      retryDelay: (attemptIndex) => Math.min(1000 * Math.pow(2, attemptIndex), 30000), // Exponential backoff starting at 1s, maxing out at 30s
      refetchOnWindowFocus: queryCacheProfiles.standard.refetchOnWindowFocus,
    },
  },
});

// Step 238: admin dashboard queries cache 60s and refetch every 60s.
queryClient.setQueryDefaults(['admin', 'dashboard'], {
  staleTime: 60 * 1000,
  refetchInterval: 60 * 1000,
});
queryClient.setQueryDefaults(['analytics'], queryCacheProfiles.analytics);
queryClient.setQueryDefaults(['payouts'], queryCacheProfiles.analytics);
queryClient.setQueryDefaults(['checkout'], queryCacheProfiles.critical);
queryClient.setQueryDefaults(['payments'], queryCacheProfiles.critical);
