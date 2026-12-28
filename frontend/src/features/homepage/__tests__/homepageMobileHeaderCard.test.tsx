import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const read=(p:string)=>fs.readFileSync(path.resolve(process.cwd(),p),'utf8');
describe('homepage mobile header/card',()=>{
 it('global app header excluded on homepage (no duplicated logo/cart)',()=>{
  const app=read('src/App.jsx');
  expect(app).toMatch(/!isAuthPage && location\.pathname !== '\/'/);
 });
 it('logo not cropped by object-fit cover',()=>{
  const css=read('src/features/homepage/homepage.css');
  expect(css).not.toMatch(/\.homepage \.brand-logo\s*\{[^}]*object-fit:\s*cover/);
  expect(css).toMatch(/\.homepage \.brand-logo\s*\{[^}]*object-fit:\s*contain/);
 });
 it('mobile cart reachable in homepage header bar',()=>{
  expect(read('src/features/homepage/Header.jsx')).toContain('header-cart-mobile');
 });
 it('card venue wraps instead of mid-word ellipsis',()=>{
  const css=read('src/features/homepage/homepage.css');
  expect(css).toMatch(/\.homepage \.meta-row-venue\s*\{[^}]*white-space:\s*normal/);
  expect(read('src/features/homepage/sections/TrendingSection.jsx')).toContain('meta-row-venue');
 });
});
