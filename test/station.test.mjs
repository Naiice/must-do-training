import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStation } from '../public/js/station.js';
const A = { id: 'a', title: 'เชื่อม' }, B = { id: 'b', title: 'Pinch-off' };
const done = (x, until) => ({ ...x, passed_at: '2026-12-10T01:00:00Z', valid_until: until }), todo = x => ({ ...x, passed_at: null, valid_until: null });
test('จุดตรวจให้ผ่านเฉพาะคนที่มีชื่อและดูผ่านใน process นั้น', () => {
  const r = (s, v) => { const x = checkStation(s, v); return [x.ok, x.none.length, x.left.length]; };
  assert.deepEqual(r([A], []), [false, 1, 0]); // พนักงานทั่วไป
  assert.deepEqual(r([A], [done(B, '2026-12-10T13:00:00Z')]), [false, 1, 0]); // ผ่านคนละ process
  assert.deepEqual(r([A], [todo(A)]), [false, 0, 1]);
  assert.deepEqual(r([A], [done(A, '2026-12-10T13:00:00Z'), todo(B)]), [true, 0, 0]); // ค้าง process อื่นไม่เกี่ยว
  assert.deepEqual(r([A, B], [done(A, '2026-12-10T13:00:00Z'), todo(B)]), [false, 0, 1]);
  assert.deepEqual(r([], [done(A, 'x')]), [false, 0, 0]);
  assert.equal(checkStation([A, B], [done(A, '2026-12-10T13:00:00+00:00'), done(B, '2026-12-10T01:00:00+00:00')]).valid_until, '2026-12-10T01:00:00+00:00');
});
