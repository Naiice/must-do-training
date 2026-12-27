const cfg = window.TRAINING_CONFIG;
const BUCKET = 'training-videos';
export const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { storageKey: 'must-do-training' } });

export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) {
    if (error.code === 'PGRST202') throw new Error('ฐานข้อมูลยังไม่ได้ติดตั้งตารางของระบบนี้ (ดู README ขั้นที่ 1)');
    throw new Error(/fetch|network/i.test(error.message) ? 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่' : error.message);
  }
  return data;
}

export async function videoUrl(path, seconds) {
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, Math.ceil(seconds * 2 + 3600));
  if (error) throw new Error('เปิดไฟล์วิดีโอไม่ได้: ' + error.message);
  return data.signedUrl;
}

export async function uploadVideo(file, onProgress) {
  const { data: { session } } = await sb.auth.getSession();
  const ext = (file.name.match(/\.(mp4|webm|mov|m4v)$/i)?.[1] || 'mp4').toLowerCase();
  const path = `${crypto.randomUUID()}.${ext}`;
  await new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `${cfg.supabaseUrl}/storage/v1/object/${BUCKET}/${path}`);
    x.setRequestHeader('apikey', cfg.supabaseKey);
    x.setRequestHeader('authorization', 'Bearer ' + session.access_token);
    x.setRequestHeader('content-type', file.type || 'video/mp4');
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      if (x.status < 300) return resolve();
      let m = {}; try { m = JSON.parse(x.responseText); } catch {}
      reject(new Error(x.status === 413 || m.statusCode === '413'
        ? 'ไฟล์ใหญ่เกินขนาดที่ Supabase กำหนด บีบอัดคลิปหรือเพิ่มเพดานใน Storage Settings'
        : 'อัปโหลดไม่สำเร็จ: ' + (m.message || x.status)));
    };
    x.onerror = () => reject(new Error('อัปโหลดไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'));
    x.send(file);
  });
  return path;
}
