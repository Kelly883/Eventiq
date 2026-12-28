import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

describe('cart mobile fixes', () => {
  it('hero total wraps instead of truncating NGN amount', () => {
    const src = read('../CartPage.jsx');
    expect(src).not.toContain('truncate text-xl');
    expect(src).toContain('break-words');
  });

  it('cart badge anchors to icon, label outside stage (never clipped)', () => {
    const src = read('../../components/CartNavLink.jsx');
    const stageEnd = src.indexOf('</span>\n      {showLabel');
    expect(stageEnd).toBeGreaterThan(-1);
    expect(src).toContain('whitespace-nowrap');
    // badge rendered inside stage, before label
    expect(src.indexOf('cart-count-badge')).toBeLessThan(stageEnd);
  });
});
