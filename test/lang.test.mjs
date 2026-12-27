import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEXT, t, setLang } from '../public/js/lang.js';
import { REASON } from '../public/js/ui.js';

test('ทุกข้อความที่พนักงานเห็นมีคำแปลครบ และตัวแปรตรงกัน', () => {
  const src = readFileSync(new URL('../public/js/kiosk.js', import.meta.url), 'utf8');
  const used = [...src.matchAll(/\bt\(([^;`]*?)\)/g)].flatMap(m => [...m[1].matchAll(/'([^']*[\u0E00-\u0E7F][^']*)'/g)].map(x => x[1]));
  const errors = [...src.matchAll(/(?:new Error\(|fatal = )'([^']+)'/g)].map(m => m[1]).filter(x => !x.includes('แล้วกดอีกครั้ง'));
  const counts = [...src.matchAll(/'([^']*\{n\}[^']*)'/g)].map(m => m[1]);
  assert.ok(used.length > 20 && counts.length >= 4);
  for (const k of [...used, ...errors, ...counts, ...Object.values(REASON)]) assert.ok(TEXT[k], 'ขาดคำแปล: ' + k);
  const vars = s => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [k, row] of Object.entries(TEXT)) for (const x of row) { assert.ok(x); assert.equal(vars(x), vars(k), k); assert.ok(!/[\u0E00-\u0E7F]/.test(x), k); }
  const root = {}; setLang('zh', root); assert.equal(t('ไลน์ {n}', { n: 4 }), '4线'); assert.equal(root.lang, 'zh'); setLang('th', root);
});
