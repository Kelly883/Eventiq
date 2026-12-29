import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname = frontend/src/__tests__
const frontendRoot = resolve(__dirname, '../..');
const publicFile = (href: string) => resolve(frontendRoot, 'public', href.replace(/^\//, ''));

// NOTE: the PNG/ICO raster set (favicon-16/32.png, favicon.ico,
// apple-touch-icon.png, icons/icon-192/512.png, icons/maskable-512.png)
// exists locally but cannot ride the UTF-8 snapshot push route; until those
// binaries land via a binary-capable route, index.html/manifest reference
// the SVG only so nothing 404s. Restore the raster links + PNG size pins
// in the same change that lands the binaries.
describe('favicon + web app manifest', () => {
  it('index.html links the EventIQ favicon, not the Vite default', () => {
    const html = readFileSync(resolve(frontendRoot, 'index.html'), 'utf8');
    expect(html).not.toContain('/vite.svg');
    expect(html).toContain('rel="icon" type="image/svg+xml" href="/favicon.svg"');
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('<meta name="theme-color" content="#4F46E5" />');
  });

  it('every linked icon file exists and is non-empty', () => {
    for (const href of ['/favicon.svg', '/manifest.webmanifest']) {
      expect(existsSync(publicFile(href)), href).toBe(true);
      expect(statSync(publicFile(href)).size, href).toBeGreaterThan(0);
    }
  });

  it('manifest is valid and every icon it names exists', () => {
    const manifest = JSON.parse(readFileSync(publicFile('/manifest.webmanifest'), 'utf8'));
    expect(manifest.name).toMatch(/EventIQ/);
    expect(manifest.short_name).toBe('EventIQ');
    expect(manifest.start_url).toBe('/');
    const purposes = manifest.icons.map((icon: { purpose: string }) => icon.purpose);
    expect(purposes).toContain('any');
    expect(purposes).toContain('maskable');
    for (const icon of manifest.icons) {
      expect(existsSync(publicFile(icon.src)), icon.src).toBe(true);
      expect(statSync(publicFile(icon.src)).size, icon.src).toBeGreaterThan(0);
    }
  });
});
