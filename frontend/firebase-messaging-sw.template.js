// Firebase Cloud Messaging service worker — TEMPLATE.
// vite.config.js substitutes the __FIREBASE_*__ placeholders from the
// VITE_FIREBASE_* build-time env vars (public client identifiers, not
// secrets) and emits the result as /firebase-messaging-sw.js in the
// build output (and serves it in dev). Never hard-code real values here.
// If the env vars are unset, the emitted worker is a no-op.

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

// Focus/open the app when a notification is clicked.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clients) => {
      if (clients.length > 0) {
        return clients[0].focus();
      }
      return self.clients.openWindow('/');
    })
  );
});
