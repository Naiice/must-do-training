export const $ = (s, root = document) => root.querySelector(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const clock = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const when = t => t ? new Date(t).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' }) : '';
export const hhmm = t => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const lineLabel = l => !l ? 'ไม่ระบุไลน์' : /^\d+$/.test(l) ? 'ไลน์ ' + l : l;
let timer;
export function toast(text) { const t = $('#toast'); t.textContent = text; clearTimeout(timer); timer = setTimeout(() => t.textContent = '', 4500); }
export const STATUS = { passed: ['ผ่าน', 'ok'], failed: ['ไม่ผ่าน', 'no'], incomplete: ['ดูไม่จบ', 'no'], in_progress: ['กำลังดู', 'wait'] };
export const REASON = { no_face: 'ไม่พบใบหน้าหน้าจอ', eyes_closed: 'หลับตา', looking_away: 'ไม่ได้มองจอ', wrong_person: 'เปลี่ยนคนดู' };
export function csv(name, head, rows) {
  // ใส่ ' นำหน้าค่าที่ Excel อาจตีความเป็นสูตร
  const cell = v => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
