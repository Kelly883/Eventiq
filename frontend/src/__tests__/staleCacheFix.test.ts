import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS module
import { shouldReloadForBuild, withBuster, withoutBuster } from '../lib/buildVersion.js';
import viteConfig from '../../vite.config.js?raw';
import swTemplate from '../../firebase-messaging-sw.template.js?raw';
import firebaseSource from '../config/firebase.ts?raw';
import mainSource from '../main.jsx?raw';

describe('stale design first-visit fix', () => {
  it('reloads once when embedded build is stale', () => {
    expect(shouldReloadForBuild({ embedded: 'a', latest: 'b', attempted: null })).toBe(true);
    expect(shouldReloadForBuild({ embedded: 'b', latest: 'b', attempted: null })).toBe(false);
    expect(shouldReloadForBuild({ embedded: 'a', latest: 'b', attempted: 'b' })).toBe(false);
    expect(shouldReloadForBuild({ embedded: null, latest: 'b', attempted: null })).toBe(false);
    expect(shouldReloadForBuild({ embedded: 'a', latest: null, attempted: null })).toBe(false);
  });

  it('cache-buster preserves path/query/hash and strips cleanly', () => {
    const busted = withBuster('https://x.test/events/13?ref=a#tickets', 'b2');
    expect(busted).toContain('/events/13?ref=a&__ei_v=b2#tickets');
    expect(withoutBuster(busted)).toBe('https://x.test/events/13?ref=a#tickets');
  });

  it('build embeds id, emits version.json, hashes assets', () => {
    expect(viteConfig).toContain('eventiq-build');
    expect(viteConfig).toContain("fileName: 'version.json'");
    expect(viteConfig).toContain("entryFileNames: 'assets/[name]-[hash].js'");
    expect(mainSource).toContain('ensureFreshBuild');
  });

  it('service worker activates immediately and updates per build', () => {
    expect(swTemplate).toContain('self.skipWaiting()');
    expect(swTemplate).toContain('self.clients.claim()');
    expect(swTemplate).toContain('__BUILD_ID__');
    expect(firebaseSource).toContain("updateViaCache: 'none'");
    expect(firebaseSource).toContain('registration.update()');
  });
});
