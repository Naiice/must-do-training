// คัดลอกไลบรารีและโมเดล AI ลง public/vendor เพื่อให้เว็บทำงานได้โดยไม่พึ่ง CDN
import { cp, mkdir, rm, readdir } from 'node:fs/promises';
const out = 'public/vendor', nm = 'node_modules';
await rm(out, { recursive: true, force: true });
for (const d of ['face-api/model', 'face_mesh', 'fonts']) await mkdir(`${out}/${d}`, { recursive: true });
await cp(`${nm}/@supabase/supabase-js/dist/umd/supabase.js`, `${out}/supabase.js`);
await cp(`${nm}/@vladmandic/face-api/dist/face-api.esm.js`, `${out}/face-api/face-api.esm.js`);
for (const m of ['ssd_mobilenetv1_model', 'face_landmark_68_model', 'face_recognition_model'])
  for (const f of [`${m}-weights_manifest.json`, `${m}.bin`]) await cp(`${nm}/@vladmandic/face-api/model/${f}`, `${out}/face-api/model/${f}`);
for (const f of await readdir(`${nm}/@mediapipe/face_mesh`))
  if (f.startsWith('face_mesh')) await cp(`${nm}/@mediapipe/face_mesh/${f}`, `${out}/face_mesh/${f}`);
for (const s of ['thai', 'latin']) for (const w of [400, 600, 700])
  await cp(`${nm}/@fontsource/ibm-plex-sans-thai-looped/files/ibm-plex-sans-thai-looped-${s}-${w}-normal.woff2`, `${out}/fonts/${s}-${w}.woff2`);
for (const w of [400, 600, 700])
  await cp(`${nm}/@fontsource/noto-sans-myanmar/files/noto-sans-myanmar-myanmar-${w}-normal.woff2`, `${out}/fonts/myanmar-${w}.woff2`);
console.log('vendor ready');
