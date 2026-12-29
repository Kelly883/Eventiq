import Echo from 'laravel-echo';
import Pusher from 'pusher-js';
import { getAuthToken } from '../../auth/services/authTokenStorage';

// Attach Pusher to window object for Laravel Echo compatibility
if (typeof window !== 'undefined') {
  window.Pusher = Pusher;
}

let echoInstance = null;

/**
 * Get or initialize the Laravel Echo instance for real-time event broadcasting.
 */
export const getEchoInstance = () => {
  if (typeof window === 'undefined') return null;

  if (!echoInstance) {
    try {
      const pusherKey = import.meta.env.VITE_PUSHER_APP_KEY;
      const cluster = import.meta.env.VITE_PUSHER_APP_CLUSTER || 'mt1';
      const wsHost = import.meta.env.VITE_PUSHER_HOST || undefined;
      const wsPort = import.meta.env.VITE_PUSHER_PORT || undefined;

      // Fail loud on missing config instead of silently connecting with a
      // bogus key — callers already handle a null instance.
      if (!pusherKey) {
        console.warn('[echo] VITE_PUSHER_APP_KEY is not configured; realtime features disabled.');
        return null;
      }

      echoInstance = new Echo({
        broadcaster: 'pusher',
        key: pusherKey,
        cluster: cluster,
        forceTLS: true,
        wsHost: wsHost,
        // TLS only: the configured port is the wss port; never
        // offer a plaintext ws endpoint.
        wssPort: wsPort ? parseInt(wsPort, 10) : undefined,
        disableStats: true,
        enabledTransports: ['wss'],
        // Private/presence channels authorize against the API with the
        // same bearer token as axios, read fresh per authorization so a
        // login/rotation after Echo init is honoured.
        authorizer: (channel) => ({
          authorize: (socketId, callback) => {
            const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
            fetch(`${base}/broadcasting/auth`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${getAuthToken() || ''}`,
              },
              body: JSON.stringify({ socket_id: socketId, channel_name: channel.name }),
            })
              .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`broadcast auth ${r.status}`))))
              .then((data) => callback(null, data))
              .catch((error) => callback(error, null));
          },
        }),
      });
      console.log('Laravel Echo client initialized successfully.');
    } catch (error) {
      console.error('Failed to initialize Laravel Echo client:', error);
    }
  }

  return echoInstance;
};
