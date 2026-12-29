import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Production builds REQUIRE VITE_API_BASE_URL so the deployed SPA talks to a
// real API. The old env.ts guard never actually failed the build (modules are
// not executed during bundling) — it only threw at runtime, producing a
// permanent white page. This build-time gate makes the failure loud, early,
// and fixable before anything is deployed.
import path from 'path'
import fs from 'fs'

// Emits /firebase-messaging-sw.js from firebase-messaging-sw.template.js
// with VITE_FIREBASE_* public client config injected at build time, so
// no Firebase values are committed to the repo. Also serves it in dev.
// Unique per deploy: git SHA when the host provides it, else build time.
// Embedded in index.html + emitted as /version.json so a stale cached
// HTML copy can detect the new deploy and self-heal (src/lib/buildVersion.js).
// Also substituted into the service worker so its bytes change every
// deploy and browsers pick up the new worker immediately.
const BUILD_ID =
  process.env.RENDER_GIT_COMMIT ||
  process.env.VERCEL_GIT_COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  `build-${Date.now()}`;

function buildVersion() {
  return {
    name: 'eventiq-build-version',
    transformIndexHtml(html) {
      return html.replace(
        '</head>',
        `    <meta name="eventiq-build" content="${BUILD_ID}" />\n  </head>`);
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId: BUILD_ID }),
      });
    },
  };
}

function firebaseServiceWorker(env) {
  const render = () => {
    const template = fs.readFileSync(
      path.resolve(__dirname, 'firebase-messaging-sw.template.js'), 'utf8');
    const values = {
      __FIREBASE_API_KEY__: env.VITE_FIREBASE_API_KEY || '',
      __FIREBASE_AUTH_DOMAIN__: env.VITE_FIREBASE_AUTH_DOMAIN || '',
      __FIREBASE_PROJECT_ID__: env.VITE_FIREBASE_PROJECT_ID || '',
      __FIREBASE_STORAGE_BUCKET__: env.VITE_FIREBASE_STORAGE_BUCKET || '',
      __FIREBASE_MESSAGING_SENDER_ID__: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      __FIREBASE_APP_ID__: env.VITE_FIREBASE_APP_ID || '',
    };
    return Object.entries(values).reduce(
      (out, [key, value]) => out.split(key).join(JSON.stringify(value)), template)
      .split('__BUILD_ID__').join(BUILD_ID);
  };
  return {
    name: 'firebase-messaging-sw',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'firebase-messaging-sw.js', source: render() });
    },
    configureServer(server) {
      server.middlewares.use('/firebase-messaging-sw.js', (req, res) => {
        res.setHeader('Content-Type', 'application/javascript');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.end(render());
      });
    },
  };
}

// MSW is dev-only (main.jsx gates it behind import.meta.env.DEV), but
// Vite copies public/ verbatim into dist, which would ship
// mockServiceWorker.js to production. Deleting the file would break
// dev MSW (the worker must be served from public/), so strip the
// copied file from build output instead — every build except an
// explicit --mode mock build.
function excludeMockServiceWorker(mode) {
  let outDir = 'dist'
  return {
    name: 'exclude-mock-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    closeBundle() {
      if (mode === 'mock') return
      fs.rmSync(path.resolve(__dirname, outDir, 'mockServiceWorker.js'), { force: true })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  if (mode === 'production' && !env.VITE_API_BASE_URL) {
    throw new Error(
      'Missing required environment variable: VITE_API_BASE_URL. ' +
        'For a production build, set it before building, e.g. ' +
        'VITE_API_BASE_URL=https://eventiq-api.onrender.com npm run build'
    )
  }
  return {
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src')
      }
    },
    plugins: [react({ jsxRuntime: 'automatic' }), firebaseServiceWorker(env), buildVersion(), excludeMockServiceWorker(mode)],
  server: {
    port: 3000,
    // Loopback only by default: binding 0.0.0.0 with allowedHosts: true is
    // the network-exposed dev-server RCE combination (CVE-2026-39363 class).
    // For LAN/container access set VITE_DEV_HOST=0.0.0.0 and, if needed,
    // VITE_ALLOWED_HOSTS=host1,host2 explicitly.
    host: process.env.VITE_DEV_HOST || '127.0.0.1',
    allowedHosts: process.env.VITE_ALLOWED_HOSTS
      ? process.env.VITE_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean)
      : undefined,
    proxy: {
      // Forward API requests through the dev server so same-origin cookies
      // and CORS behave consistently during local development.
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // Sanctum's csrf-cookie route is registered at /sanctum/csrf-cookie
      // (without /api prefix). The SPA's axios baseURL includes /api, so
      // requests go to /api/sanctum/csrf-cookie. This proxy strips the
      // /api prefix and forwards to the backend's /sanctum path.
      '/sanctum': {
        target: 'http://localhost:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // Explicit content-hashed names: hashed assets may be cached
        // forever (immutable); only index.html/version.json/SW revalidate.
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react-dom') || id.includes('react-router') || id.includes('/react/')) return 'vendor-react'
            if (id.includes('@tanstack')) return 'vendor-tanstack'
            // recharts is a React component library that calls hooks
            // internally -- grouping it into vendor-heavy alongside
            // firebase/date-fns (neither of which touch React at all) put
            // it in a separate chunk from vendor-react. That's the classic
            // Vite/Rollup pitfall for "Cannot read properties of undefined
            // (reading 'useState')": recharts ends up evaluating before
            // vendor-react has initialized, or resolving against a second,
            // undefined React reference across the chunk boundary. Confirmed
            // via a real headless-browser load of the built app -- the
            // error's stack trace pointed directly at vendor-heavy.
            // firebase/date-fns have no such dependency and are safe to
            // keep isolated.
            if (id.includes('firebase') || id.includes('@firebase') || id.includes('date-fns')) return 'vendor-heavy'
            // Non-React heavy deps: safe to isolate for long-term caching.
            // (React-coupled libs like recharts/@tiptap stay with their
            // importing lazy chunk — see the vendor-heavy note above.)
            if (id.includes('/jsqr/')) return 'vendor-qr'
            if (id.includes('/axios/') || id.includes('/zod/')) return 'vendor-http'
            if (id.includes('/i18next/') || id.includes('i18next-browser-languagedetector')) return 'vendor-i18n'
            // let other deps stay with the chunks that import them (better code-splitting)
          }
        }
      }
    }
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './tests/setup.ts',
    include: ['src/**/*.test.{ts,tsx}'],
    // Heavy jsdom component tests exceed the 5s default on slow CI runners
    // (step 326 flake); assertions still gate, only the ceiling moves.
    testTimeout: 20000, // scripts/*.test.ts are node:test files, run via `node --import tsx --test`
  }
  }
})
