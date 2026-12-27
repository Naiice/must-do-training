// กล้อง + โมเดล: face-api (ยืนยันตัวตน ชุดเดียวกับระบบลงเวลา) และ MediaPipe Face Mesh (แนวสายตา)
import { measure } from './attention.js';
let faceapi, mesh, meshResult, loading;

export function loadModels() {
  return loading ??= (async () => {
    faceapi = await import('../vendor/face-api/face-api.esm.js');
    await faceapi.tf.setBackend('webgl').catch(() => {});
    await faceapi.tf.ready();
    const url = 'vendor/face-api/model';
    await Promise.all([faceapi.nets.ssdMobilenetv1, faceapi.nets.faceLandmark68Net, faceapi.nets.faceRecognitionNet].map(n => n.loadFromUri(url)));
    mesh = new window.FaceMesh({ locateFile: f => 'vendor/face_mesh/' + f });
    mesh.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
    mesh.onResults(r => { meshResult = r.multiFaceLandmarks?.[0] || null; });
    await mesh.initialize();
  })().catch(e => { loading = null; throw new Error('โหลดโมเดล AI ไม่สำเร็จ: ' + e.message); });
}

export async function openCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('เบราว์เซอร์ไม่อนุญาตให้ใช้กล้อง ต้องเปิดเว็บผ่าน HTTPS');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    throw new Error(e.name === 'NotAllowedError' ? 'กล้องถูกปิดกั้น กดไอคอนกล้องในแถบที่อยู่เว็บแล้วเลือกอนุญาต'
      : e.name === 'NotFoundError' ? 'ไม่พบกล้อง ตรวจสอบสายกล้องแล้วโหลดหน้าใหม่' : 'เปิดกล้องไม่ได้: ' + e.message);
  }
  video.srcObject = stream; video.muted = true; video.playsInline = true;
  await video.play();
  return stream;
}
export const closeCamera = s => s?.getTracks().forEach(t => t.stop());

// ใบหน้าที่ใหญ่ที่สุด = คนที่ยืนใกล้เครื่องที่สุด
export async function descriptor(input, minWidth = 0.1) {
  const all = await faceapi.detectAllFaces(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks().withFaceDescriptors();
  const best = all.sort((a, b) => b.detection.box.area - a.detection.box.area)[0];
  if (!best) return null;
  return { value: Array.from(best.descriptor), near: best.detection.box.width / (input.videoWidth || input.width) >= minWidth };
}
export const distance = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

export async function gaze(video) {
  meshResult = null;
  await mesh.send({ image: video });
  return meshResult ? measure(meshResult, video.videoWidth, video.videoHeight) : null;
}

// กล้องถูกปิดฝาหรือห้องมืด
export function isDark(video) {
  const c = document.createElement('canvas'); c.width = 32; c.height = 24;
  const g = c.getContext('2d'); g.drawImage(video, 0, 0, 32, 24);
  const d = g.getImageData(0, 0, 32, 24).data;
  let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
  return sum / (32 * 24 * 3) < 18;
}
