// ตรรกะตรวจการมองจอ แยกจากกล้องและหน้าเว็บเพื่อให้ทดสอบได้
// หน่วยเป็นองศา: yaw บวก = หันไปทางขวาของภาพ, pitch บวก = ก้มลง

export const LIMITS = {
  gazeYaw: 24,      // แนวสายตา (ศีรษะ + ลูกตา) เบนจากจุดกลางจอ
  gazePitch: 20,
  headYaw: 40,      // หันศีรษะมากเกินไป แม้จะเหลือบตากลับมา
  headPitch: 30,
  closedRatio: 0.5, // ตาเปิดน้อยกว่าครึ่งหนึ่งของตอนตั้งค่า
  lookGrace: 0.6,   // ละสายตาสั้นกว่านี้ (วินาที) ไม่นับ
  blinkGrace: 1.0   // กะพริบตาไม่นับ
};

const deg = r => r * 180 / Math.PI;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// lm: จุดใบหน้า 478 จุดจาก MediaPipe Face Mesh (refineLandmarks)
export function measure(lm, w, h) {
  const p = i => [lm[i].x * w, lm[i].y * h, lm[i].z * w];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const r = sub(p(454), p(234)), d = sub(p(152), p(10));
  // เวกเตอร์ชี้ออกจากหน้า (z ลบ = เข้าหากล้อง)
  const f = [-(r[1] * d[2] - r[2] * d[1]), -(r[2] * d[0] - r[0] * d[2]), -(r[0] * d[1] - r[1] * d[0])];
  const yaw = deg(Math.atan2(f[0], -f[2])), pitch = deg(Math.atan2(f[1], Math.hypot(f[0], f[2])));

  const eye = (left, right, iris, top, bottom) => {
    const a = p(left), b = p(right), c = p(iris);
    const ax = b[0] - a[0], ay = b[1] - a[1], len2 = ax * ax + ay * ay;
    const cx = c[0] - a[0], cy = c[1] - a[1];
    const t = p(top), u = p(bottom);
    return {
      h: (cx * ax + cy * ay) / len2 - 0.5,
      v: (cy * ax - cx * ay) / len2,
      open: Math.hypot(t[0] - u[0], t[1] - u[1]) / Math.sqrt(len2)
    };
  };
  const e1 = eye(33, 133, 468, 159, 145), e2 = eye(362, 263, 473, 386, 374);
  const avg = k => (e1[k] + e2[k]) / 2;
  // รัศมีลูกตาประมาณ 0.43 เท่าของความกว้างดวงตา
  const angle = v => deg(Math.asin(clamp(v / 0.43, -1, 1)));
  return {
    yaw, pitch, open: avg('open'),
    gazeYaw: yaw + angle(avg('h')),
    gazePitch: pitch + 0.6 * angle(avg('v')), // แนวตั้งแม่นยำน้อยกว่าเพราะเปลือกตาบัง
    size: Math.hypot(r[0], r[1]) / w
  };
}

const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// ค่าอ้างอิงขณะมองกลางจอ คืน null ถ้ายังไม่นิ่งหรือหันหน้าออกจากกล้องมากเกินไป
export function calibrate(samples) {
  if (samples.length < 12) return null;
  const base = {};
  for (const k of ['yaw', 'pitch', 'gazeYaw', 'gazePitch', 'open']) base[k] = median(samples.map(s => s[k]));
  const steady = samples.filter(s => Math.abs(s.gazeYaw - base.gazeYaw) < 8 && Math.abs(s.gazePitch - base.gazePitch) < 8).length / samples.length;
  if (steady < 0.7 || Math.abs(base.yaw) > 35 || Math.abs(base.pitch) > 35 || base.open < 0.1) return null;
  return base;
}

// คืนเหตุผลที่ถือว่าไม่ได้ดูจอ หรือ null ถ้ากำลังดูอยู่
export function classify(m, base, limits = LIMITS) {
  if (!m) return 'no_face';
  if (m.open < base.open * limits.closedRatio) return 'eyes_closed';
  if (Math.abs(m.yaw - base.yaw) > limits.headYaw || Math.abs(m.pitch - base.pitch) > limits.headPitch
    || Math.abs(m.gazeYaw - base.gazeYaw) > limits.gazeYaw
    || Math.abs(m.gazePitch - base.gazePitch) > limits.gazePitch) return 'looking_away';
  return null;
}

// สะสมเวลาละสายตาตามเวลาของคลิป (ช่วงที่คลิปค้างจึงไม่ถูกนับ)
export class AttentionMeter {
  constructor(duration, maxPct, limits = LIMITS) {
    this.duration = duration; this.maxPct = maxPct; this.limits = limits;
    this.away = 0; this.events = []; this.last = 0; this.start = null; this.counted = false; this.reason = null;
  }
  get pct() { return this.away / this.duration * 100; }
  get over() { return this.pct > this.maxPct; }
  get isAway() { return this.counted; }
  update(t, reason) {
    const dt = Math.max(0, t - this.last);
    const from = this.last;
    this.last = Math.max(this.last, t);
    if (!reason) { this.close(from); return; }
    if (this.start === null) { this.start = from; this.reason = reason; }
    if (this.counted) { this.away += dt; return; }
    this.reason = reason;
    const grace = reason === 'eyes_closed' ? this.limits.blinkGrace : this.limits.lookGrace;
    if (this.last - this.start >= grace) { this.away += this.last - this.start; this.counted = true; }
  }
  close(t = this.last) {
    if (this.counted) this.events.push({ from: +this.start.toFixed(1), to: +t.toFixed(1), reason: this.reason });
    this.start = null; this.counted = false; this.reason = null;
  }
}
