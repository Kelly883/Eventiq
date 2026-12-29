import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (name: string) => readFileSync(resolve(__dirname, '../pages', name), 'utf8');

describe('Turnstile explicit rendering', () => {
  it('register renders explicitly instead of relying on script-load auto-render', () => {
    const source = read('RegisterPage.jsx');
    expect(source).toContain('window.turnstile.render(captchaRef.current');
    expect(source).toContain("'error-callback'");
    expect(source).toContain('window.turnstile.reset(captchaWidgetIdRef.current)');
    expect(source).not.toContain('className="cf-turnstile"');
  });

  it('login stores widget id and resets after consumed-token failures', () => {
    const source = read('LoginPage.jsx');
    expect(source).toContain('captchaWidgetIdRef.current = window.turnstile.render');
    expect(source).toContain("'error-callback'");
    expect(source).toContain('window.turnstile.reset(captchaWidgetIdRef.current)');
  });
});
