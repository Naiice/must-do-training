// เก็บคลิปไว้ในเครื่องหน้างาน: ดาวน์โหลดครั้งเดียวต่อเครื่อง แล้วเล่นจากในเครื่อง
// ไฟล์ของแต่ละวิดีโอไม่เคยถูกเปลี่ยนใต้ชื่อเดิม จึงใช้ชื่อไฟล์เป็นคีย์ได้โดยไม่ต้องตรวจเวอร์ชัน
import { videoUrl } from './api.js';
const NAME = 'training-clips', USED = 'training-clips-used', KEEP_DAYS = 14;
const key = path => '/__clip/' + path;
const readUsed = () => { try { return JSON.parse(localStorage.getItem(USED)) || {}; } catch { return {}; } };
const writeUsed = u => { try { localStorage.setItem(USED, JSON.stringify(u)); } catch {} };

async function download(path, seconds, onProgress) {
  const res = await fetch(await videoUrl(path, seconds), { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) throw new Error('ดาวน์โหลดวิดีโอไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่');
  const total = +res.headers.get('content-length') || 0, parts = [], reader = res.body.getReader();
  let got = 0;
  try {
    for (let r; !(r = await reader.read()).done;) { parts.push(r.value); got += r.value.length; if (total) onProgress(Math.min(100, Math.floor(got / total * 100))); }
  } catch { throw new Error('ดาวน์โหลดวิดีโอไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'); }
  return new Blob(parts, { type: res.headers.get('content-type') || 'video/mp4' });
}

// คืน URL สำหรับเล่น, release = คืนหน่วยความจำ, forget = ลบไฟล์ที่เสียออกจากเครื่อง
export async function openClip(path, seconds, onProgress = () => {}) {
  const store = await window.caches?.open(NAME).catch(() => null);
  let blob = await store?.match(key(path)).then(r => r?.blob()).catch(() => null);
  if (!blob?.size) {
    blob = await download(path, seconds, onProgress);
    if (store) {
      navigator.storage?.persist?.().catch(() => {});
      const save = () => store.put(key(path), new Response(blob, { headers: { 'content-type': blob.type } }));
      // พื้นที่เต็ม: ล้างคลิปอื่นแล้วลองอีกครั้ง ถ้ายังไม่ได้ก็เล่นรอบนี้จากหน่วยความจำ
      await save().catch(async () => { for (const k of await store.keys()) await store.delete(k); await save(); }).catch(() => {});
    }
  }
  if (store) prune(store, path).catch(() => {});
  const url = URL.createObjectURL(blob);
  return { url, release: () => URL.revokeObjectURL(url), forget: () => store?.delete(key(path)) };
}

// ลบคลิปที่ไม่ได้ใช้เกินกำหนด
async function prune(store, current) {
  const used = readUsed(), now = Date.now(), next = {};
  used[current] = now;
  for (const k of await store.keys()) {
    const path = decodeURIComponent(new URL(k.url).pathname).replace('/__clip/', ''), at = used[path] ?? now;
    if (now - at > KEEP_DAYS * 864e5) await store.delete(k); else next[path] = at;
  }
  writeUsed(next);
}

export async function clearClips() { writeUsed({}); await window.caches?.delete(NAME).catch(() => {}); }
