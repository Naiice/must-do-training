// ตัดสินผลที่จุดตรวจ: ต้องมีชื่อในทุก process ที่เลือก และดูผ่านในกะนี้ครบทุกอัน
export function checkStation(station, videos) {
  const mine = station.map(s => videos.find(v => v.id === s.id));
  const none = station.filter((s, i) => !mine[i]), left = station.filter((s, i) => mine[i] && !mine[i].passed_at);
  const ok = station.length > 0 && !none.length && !left.length;
  return { ok, none, left, valid_until: ok ? mine.map(v => v.valid_until).sort((a, b) => new Date(a) - new Date(b))[0] : null };
}
