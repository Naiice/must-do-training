import { $, esc } from './ui.js';
import { sb, rpc } from './api.js';
import { clearClips } from './clips.js';
import { scanView } from './kiosk.js';
import { videosView, peopleView, historyView } from './admin.js';

const app = $('#app');
const ROUTES = {
  kiosk: ['ดูวิดีโอ', a => scanView(a, 'kiosk')], gate: ['ตรวจก่อนเข้าไลน์', a => scanView(a, 'gate')],
  videos: ['จัดการวิดีโอ', videosView, true], people: ['สิทธิ์เข้าไลน์', peopleView, true], history: ['ประวัติ', historyView, true]
};
let role = null, stop = null;

function login(message = '') {
  $('#top').innerHTML = '';
  const demo = window.TRAINING_CONFIG.demo;
  app.innerHTML = `<form class="login"><h1>Must-do Training</h1><p class="muted">เข้าสู่ระบบด้วยบัญชีผู้ดูแลหรือบัญชีเครื่อง</p>
    <label>อีเมล<input type="email" name="email" autocomplete="username" required value="${esc(demo?.email)}"></label><label>รหัสผ่าน<input type="password" name="password" autocomplete="current-password" required value="${esc(demo?.password)}"></label>
    <p class="error" role="alert">${esc(message)}</p><button class="btn big">เข้าสู่ระบบ</button></form>`;
  $('form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), b = $('.btn'); b.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') });
    if (error) { $('.error').textContent = /invalid/i.test(error.message) ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' : 'เข้าสู่ระบบไม่ได้: ' + error.message; b.disabled = false; return; }
    enter();
  };
}

async function enter() {
  try { role = await rpc('training_role'); } catch (e) { await sb.auth.signOut({ scope: 'local' }); return login(e.message); }
  if (!role) { await sb.auth.signOut({ scope: 'local' }); return login('บัญชีนี้ยังไม่ได้รับสิทธิ์ในระบบ Must-do Training'); }
  route();
}

function route() {
  if (!role) return;
  if (typeof stop === 'function') stop();
  stop = null;
  let key = location.hash.slice(2);
  if (!ROUTES[key] || (ROUTES[key][2] && role !== 'admin')) key = role === 'admin' ? 'videos' : 'kiosk';
  $('#top').innerHTML = `<strong>Must-do Training</strong>${Object.entries(ROUTES).filter(([, r]) => !r[2] || role === 'admin').map(([k, r]) => `<a href="#/${k}" ${k === key ? 'aria-current="page"' : ''}>${r[0]}</a>`).join('')}<button id="out">ออกจากระบบ</button>`;
  $('#out').onclick = async () => { if (typeof stop === 'function') stop(); stop = null; role = null; await clearClips(); await sb.auth.signOut({ scope: 'local' }); login(); };
  const r = ROUTES[key][1](app);
  if (typeof r === 'function') stop = r;
}
addEventListener('hashchange', route);
const { data } = await sb.auth.getSession();
if (data.session) enter(); else login();
