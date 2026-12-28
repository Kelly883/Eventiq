// Firebase Cloud Messaging service worker — TEMPLATE.
// vite.config.js substitutes the __FIREBASE_*__ placeholders from the
// VITE_FIREBASE_* build-time env vars (public client identifiers, not
// secrets) and emits the result as /firebase-messaging-sw.js in the
// build output (and serves it in dev). Never hard-code real values here.
// If the env vars are unset, the emitted worker is a no-op.

// Build: __BUILD_ID__ (substituted per deploy so update checks see new bytes)
self.addEventListener('install', () => {
  // Activate the new worker immediately instead of waiting for every
  // tab to close — a waiting worker is how stale designs linger.
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Drop caches from any previous worker generation.
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

const firebaseConfig = {
  apiKey: __FIREBASE_API_KEY__,
  authDomain: __FIREBASE_AUTH_DOMAIN__,
  projectId: __FIREBASE_PROJECT_ID__,
  storageBucket: __FIREBASE_STORAGE_BUCKET__,
  messagingSenderId: __FIREBASE_MESSAGING_SENDER_ID__,
  appId: __FIREBASE_APP_ID__,
};

if (firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId) {
  importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-messaging-compat.js');

  firebase.initializeApp(firebaseConfig);

  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    const title = payload.notification?.title || 'EventIQ';
    const options = {
      body: payload.notification?.body,
      icon: '/icon-192.png',
      data: payload.data,
    };

    self.registration.showNotification(title, options);
  });
} else {
  console.warn('[firebase-sw] VITE_FIREBASE_* not set at build time — push disabled.');
}

// Only same-origin absolute paths from a push payload may be opened.
// External URLs, protocol-relative //host, backslash tricks and script
// schemes are ignored — a crafted push must never send a signed-in
// user off-site. Mirrors safeInternalPath in the app bundle.
function safeInternalPath(url) {
  if (typeof url !== 'string') return null;
  var trimmed = url.trim();
  if (trimmed.charAt(0) !== '/' || trimmed.slice(0, 2) === '//') return null;
  if (trimmed.indexOf('\\') !== -1) return null;
  for (var i = 0; i < trimmed.length; i++) {
    var code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  try {
    var parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin !== self.location.origin) return null;
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return null;
  }
}

// Focus/open the app when a notification is clicked, deep-linking to
// the validated internal path carried in the payload when present.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  var data = event.notification.data || {};
  var target =
    safeInternalPath(data.url) ||
    safeInternalPath(data.deep_link) ||
    safeInternalPath(data.link) ||
    '/notifications';
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (var i = 0; i < clients.length; i++) {
          var client = clients[i];
          if ('navigate' in client) {
            return client.navigate(target).then((c) => (c || client).focus());
          }
        }
        if (clients.length > 0) return clients[0].focus();
        return self.clients.openWindow(target);
      })
  );
});
