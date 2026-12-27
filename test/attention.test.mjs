import test from 'node:test';
import assert from 'node:assert/strict';
import { measure, calibrate, classify, AttentionMeter } from '../public/js/attention.js';

// ใบหน้า 3 มิติจำลอง หมุนได้ พร้อมลูกตาที่กลอกได้ (องศา)
function face({ yaw = 0, pitch = 0, eyeYaw = 0, open = 0.3 } = {}) {
  const W = 640, H = 480, r = d => d * Math.PI / 180, lm = [];
  const put = (i, x, y, z) => {
    const cp = Math.cos(r(pitch)), sp = Math.sin(r(pitch)), cy = Math.cos(r(yaw)), sy = Math.sin(r(yaw));
    const y1 = y * cp - z * sp, z1 = y * sp + z * cp;
    lm[i] = { x: (320 + x * cy - z1 * sy) / W, y: (240 + y1) / H, z: (x * sy + z1 * cy) / W };
  };
  put(234, -70, 0, 0); put(454, 70, 0, 0); put(10, 0, -90, 0); put(152, 0, 90, 0);
  for (const [l, rr, i, t, b, c] of [[33, 133, 468, 159, 145, -32], [362, 263, 473, 386, 374, 32]]) {
    put(l, c - 14, -20, -30); put(rr, c + 14, -20, -30);
    put(i, c + 28 * 0.43 * Math.sin(r(eyeYaw)), -20, -30);
    put(t, c, -20 - 14 * open, -30); put(b, c, -20 + 14 * open, -30);
  }
  return measure(lm, W, H);
}
const base = calibrate(Array.from({ length: 20 }, () => face()));

test('วัดมุมศีรษะและลูกตาถูกทิศ', () => {
  assert.ok(Math.abs(face({ yaw: 30 }).yaw - 30) < 1);
  assert.ok(Math.abs(face({ pitch: 25 }).pitch - 25) < 1);
  assert.ok(Math.abs(face({ eyeYaw: 20 }).gazeYaw - 20) < 1);
});
test('มองจอ / หันหน้า / เหลือบตา / ก้มดูมือถือ / หลับตา', () => {
  assert.equal(classify(face(), base), null);
  assert.equal(classify(face({ yaw: 10, pitch: 5 }), base), null);
  assert.equal(classify(face({ yaw: 25, eyeYaw: -20 }), base), null, 'หันหน้าแต่ตายังมองจอ');
  assert.equal(classify(face({ yaw: 35 }), base), 'looking_away');
  assert.equal(classify(face({ eyeYaw: -35 }), base), 'looking_away');
  assert.equal(classify(face({ pitch: 30 }), base), 'looking_away');
  assert.equal(classify(face({ open: 0.05 }), base), 'eyes_closed');
  assert.equal(classify(null, base), 'no_face');
});
test('ตั้งค่าไม่ผ่านถ้าหันข้างหรือไม่นิ่ง', () => {
  assert.equal(calibrate(Array.from({ length: 20 }, () => face({ yaw: 45 }))), null);
  assert.equal(calibrate(Array.from({ length: 20 }, (_, i) => face({ yaw: i * 3 - 30 }))), null);
});
test('นับเวลาละสายตา: กะพริบไม่นับ ละจริงนับย้อนถึงต้น', () => {
  const m = new AttentionMeter(100, 15);
  let t = 0; const run = (sec, reason) => { for (let i = 0; i < sec * 10; i++) m.update(t += 0.1, reason); };
  run(10, null); run(0.3, 'eyes_closed'); run(5, null); assert.equal(m.away, 0);
  run(5, 'looking_away'); run(5, null); assert.ok(Math.abs(m.away - 5) < 0.05);
  assert.equal(m.events.length, 1); assert.equal(m.events[0].from, 15.3);
  run(9.8, 'no_face'); assert.equal(m.over, false);
  run(0.5, 'no_face'); assert.equal(m.over, true);
});
test('คลิปค้าง เวลาไม่เดิน ไม่นับ', () => {
  const m = new AttentionMeter(100, 15);
  for (let i = 0; i < 500; i++) m.update(3, 'no_face');
  assert.ok(m.away <= 3);
});
