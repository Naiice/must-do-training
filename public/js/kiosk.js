import { $, esc, clock, hhmm, sleep, REASON } from './ui.js';
import { LANGS, setLang, t } from './lang.js';
import { rpc } from './api.js';
import { openClip } from './clips.js';
import { checkStation } from './station.js';
import { loadModels, openCamera, closeCamera, descriptor, distance, gaze, isDark } from './vision.js';
import { calibrate, classify, AttentionMeter } from './attention.js';

const lineLabel = l => !l ? t('ไม่ระบุไลน์') : /^\d+$/.test(l) ? t('ไลน์ {n}', { n: l }) : l;
const STATION = 'training-station';
const demo = () => window.TRAINING_CONFIG.demo;

// mode 'kiosk' = ดูวิดีโอ, 'gate' = ตรวจสิทธิ์หน้าไลน์
export function scanView(app, mode) {
  let alive = true, stream, wake, station = null, change = false, cancel = () => {};
  const cam = document.createElement('video');
  const run = async () => {
    app.innerHTML = `<section class="scan"><div class="camera"></div><div class="side"><h1>กำลังเตรียมกล้อง</h1><p class="muted">ครั้งแรกอาจใช้เวลาสักครู่</p></div></section>`;
    $('.camera').append(cam);
    try {
      stream = await openCamera(cam);
      if (!alive) return closeCamera(stream);
      await loadModels();
      wake = await navigator.wakeLock?.request('screen').catch(() => null);
    } catch (e) { return alive && problem(e.message, run); }
    while (alive) {
      try {
        if (mode === 'gate' && !station) { station = await pickStation(change); change = false; if (!alive) return; }
        const person = await scan();
        if (!alive) return;
        if (!person) { station = null; continue; } // กดเปลี่ยนจุดตรวจ
        if (mode === 'gate') { await gate(person); continue; }
        const code = await askLanguage(person);
        if (!alive) return;
        if (code) { setLang(code, app); await train(person); }
      } catch (e) { if (alive) await new Promise(r => { const timer = setTimeout(r, 10000); problem(e.message, () => { clearTimeout(timer); r(); }); }); }
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  };

  function side(html) {
    if (!$('.scan .side')) {
      app.innerHTML = `<section class="scan"><div class="camera"></div><div class="side"></div></section>`;
      $('.camera').append(cam); cam.play().catch(() => {});
    }
    $('.scan .side').innerHTML = html;
  }
  function problem(text, retry) {
    side(`<h1>${t('ใช้งานต่อไม่ได้')}</h1><p class="error">${esc(t(text))}</p><button class="btn big">${t('ลองใหม่')}</button>`);
    $('.side .btn').onclick = retry;
  }

  async function scan() {
    setLang('th', app); // คนถัดไปเริ่มใหม่เสมอ
    side(`${mode === 'gate' ? `<p class="station">จุดตรวจ: <b>${station.map(s => esc(s.title)).join(', ')}</b> <button class="btn plain" id="change">เปลี่ยน</button></p><h1>สแกนใบหน้าก่อนเข้าไลน์</h1>` : '<h1>สแกนใบหน้าเพื่อเริ่มดูวิดีโอ</h1>'}<p class="also"><span lang="my">စကန်ဖတ်ရန် ကင်မရာကိုကြည့်ပါ</span><span lang="zh">请看向摄像头</span></p><p id="hint" role="status">กำลังหาใบหน้า</p><div id="extra"></div>`);
    if (mode === 'gate') $('#change').onclick = () => { change = true; };
    if (demo()) enrollBox();
    let last = null, unknown = 0, missing = 0;
    while (alive && !change) {
      const f = await descriptor(cam);
      if (!alive || change) return;
      const hint = $('#hint');
      if (!f) {
        last = null;
        hint.textContent = isDark(cam) ? 'ภาพจากกล้องมืด เปิดฝาปิดกล้องหรือเพิ่มแสง'
          : ++missing > 8 ? 'ยังไม่พบใบหน้า มองตรงมาที่กล้อง ถอดหน้ากาก และอย่าให้แสงอยู่ด้านหลัง' : 'กำลังหาใบหน้า ยืนหน้ากล้องและมองตรง';
      }
      else if (!f.near) { hint.textContent = 'ขยับเข้าใกล้กล้องอีกนิด'; last = null; }
      else {
        missing = 0;
        const p = await rpc('training_identify', { p_descriptor: f.value });
        if (!alive || change) return;
        if (!p.found) {
          last = null;
          if (demo()) hint.textContent = 'พบใบหน้าแล้ว แต่ยังไม่ได้บันทึกในโหมดทดลอง กดปุ่มด้านล่าง';
          else if (++unknown >= 3) {
            const url = window.TRAINING_CONFIG.registerUrl;
            hint.innerHTML = `ไม่รู้จักใบหน้านี้ ลองถอดหมวกหรือหน้ากาก ถ้ายังไม่เคยลงทะเบียน ให้ลงทะเบียนใบหน้าที่ระบบลงเวลาก่อน${url ? ` <a href="${esc(url)}">ไปหน้าลงทะเบียน</a>` : ''}`;
          }
        } else if (last === p.employee_id) return { ...p, descriptor: f.value }; // ต้องตรงกันสองครั้งติด
        else { last = p.employee_id; unknown = 0; hint.textContent = 'พบใบหน้าแล้ว กำลังยืนยัน'; continue; }
      }
      await sleep(400);
    }
  }

  // โหมดทดลองไม่มีใบหน้าจากระบบจริง ต้องบันทึกใบหน้าก่อนหนึ่งครั้ง
  function enrollBox() {
    $('#extra').innerHTML = `<button class="btn big">บันทึกใบหน้าฉันเพื่อทดลอง</button><p class="error" role="alert"></p>`;
    const b = $('#extra .btn'), msg = $('#extra .error');
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'กำลังบันทึก'; msg.textContent = '';
      try {
        let d = null;
        for (let i = 0; i < 6 && !d; i++) d = await descriptor(cam);
        if (!d) throw new Error('ไม่พบใบหน้าในภาพ มองตรงมาที่กล้องแล้วกดอีกครั้ง');
        await rpc('demo_enroll', { p_descriptor: d.value });
        b.textContent = 'บันทึกแล้ว กำลังสแกน';
      } catch (e) { msg.textContent = e.message; b.disabled = false; b.textContent = 'บันทึกใบหน้าฉันเพื่อทดลอง'; }
    };
  }

  const who = p => `<div class="who"><b>${esc(p.name)}</b>${esc(p.employee_id)}, ${esc(lineLabel(p.line))}${p.section ? ', ' + esc(p.section) : ''}</div>`;

  // คืนรหัสภาษา หรือ null ถ้าไม่เลือกในเวลาที่กำหนด
  function askLanguage(p) {
    side(`${who(p)}<div class="langs">${LANGS.map(([code, name, ask]) => `<button lang="${code}" data-lang="${code}"><b>${name}</b><span>${ask}</span></button>`).join('')}</div>
      <button class="btn plain" data-lang="">ไม่ใช่ฉัน / <span lang="my">ကျွန်ုပ်မဟုတ်ပါ</span> / <span lang="zh">不是我</span></button>`);
    return new Promise(done => {
      const timer = setTimeout(() => done(null), 30000), box = $('.side');
      box.onclick = e => { const b = e.target.closest('[data-lang]'); if (!b) return;
        clearTimeout(timer); box.onclick = null;
        if (b.dataset.lang) document.documentElement.requestFullscreen?.().catch(() => {}); // ต้องขอขณะที่มีการกดเท่านั้น
        done(b.dataset.lang);
      };
    });
  }

  const until = x => x.valid_until ? `<p><b>${t('ใช้ได้ถึง {time} น.', { time: hhmm(x.valid_until) })}</b></p>` : '';

  async function gate(p) {
    const r = checkStation(station, p.videos), list = a => `<ul>${a.map(v => `<li>${esc(v.title)}</li>`).join('')}</ul>`;
    app.innerHTML = `<section class="verdict ${r.ok ? 'ok' : 'no'}"><h1>${r.ok ? 'เข้าได้' : r.none.length ? 'ไม่มีสิทธิ์' : 'ยังเข้าไม่ได้'}</h1>
      ${who(p)}${until(r)}${r.ok ? list(station) : ''}${r.none.length ? `<p>ไม่มีรายชื่อใน process นี้</p>${list(r.none)}` : ''}${r.left.length ? `<p>ต้องดูวิดีโอให้ผ่านก่อน</p>${list(r.left)}` : ''}<button class="btn plain">เปลี่ยนจุดตรวจ</button></section>`;
    if (!await pause(6000)) change = true;
  }

  // เลือกว่าเครื่องนี้ตรวจ process ไหน จำไว้ในเครื่อง ถามใหม่เมื่อคลิปที่เลือกถูกปิดใช้งาน
  async function pickStation(ask) {
    const all = await rpc('training_stations');
    let saved = []; try { saved = JSON.parse(localStorage.getItem(STATION)) || []; } catch {}
    const found = all.filter(v => saved.includes(v.id));
    if (!ask && saved.length && found.length === saved.length) return found;
    if (!alive) return null;
    if (!all.length) throw new Error('ยังไม่มีวิดีโอที่เปิดใช้งาน ให้ผู้ดูแลเพิ่มวิดีโอก่อน');
    side(`<h1>เครื่องนี้ตรวจ process ไหน</h1><form><div class="checks">${all.map(v => `<label><input type="checkbox" name="s" value="${esc(v.id)}" ${saved.includes(v.id) ? 'checked' : ''}>${esc(v.title)}</label>`).join('')}</div>
      <p class="muted">ถ้าเลือกหลายรายการ พนักงานต้องผ่านครบทุกรายการ</p><p class="error" role="alert"></p><button class="btn big">เริ่มตรวจ</button></form>`);
    return new Promise(done => {
      cancel = () => done(null);
      $('.side form').onsubmit = e => {
        e.preventDefault();
        const ids = new FormData(e.target).getAll('s');
        if (!ids.length) { $('.side .error').textContent = 'เลือกอย่างน้อยหนึ่งรายการ'; return; }
        try { localStorage.setItem(STATION, JSON.stringify(ids)); } catch {}
        done(all.filter(v => ids.includes(v.id)));
      };
    });
  }

  // นับถอยหลังแล้วไปต่อเอง คืน false ถ้ากดปุ่มออก
  function pause(ms) {
    return new Promise(done => {
      const end = Date.now() + ms, n = $('.verdict [data-count]');
      const tick = () => { const left = Math.ceil((end - Date.now()) / 1000); if (n) n.textContent = t(n.dataset.count, { n: Math.max(0, left) }); if (left <= 0) finish(true); };
      const timer = setInterval(tick, 250);
      const finish = go => { clearInterval(timer); done(go); };
      for (const b of document.querySelectorAll('.verdict .btn')) b.onclick = () => finish(b.dataset.go === '1');
      tick();
    });
  }

  // เล่นทุกคลิปที่ค้างต่อกันเอง ไม่ผ่านก็เล่นคลิปเดิมซ้ำจนกว่าจะผ่าน
  async function train(p) {
    const pending = p.videos.filter(v => !v.passed_at);
    if (!p.videos.length) { // ไม่ได้อยู่ใน process ที่ต้องดู จึงไม่แสดงว่าได้สิทธิ์
      app.innerHTML = `<section class="verdict none"><h1>${t('ไม่มีวิดีโอที่ต้องดู')}</h1>${who(p)}<p>${t('ไม่มีรายชื่อใน Key process ถ้าไม่ถูกต้อง แจ้งหัวหน้างาน')}</p></section>`;
      return void await pause(6000);
    }
    if (!pending.length) {
      app.innerHTML = `<section class="verdict ok"><h1>${t('เข้าไลน์ได้')}</h1>${who(p)}<p>${t('ไม่มีวิดีโอค้าง เข้าไลน์ได้')}</p>${until(p)}</section>`;
      return void await pause(6000);
    }
    for (let i = 0; i < pending.length && alive;) {
      const r = await watch(p, pending[i]);
      if (!alive) return;
      const passed = r.status === 'passed';
      if (passed) i++;
      if (!await result(p, r, passed ? pending.length - i : null)) return;
    }
  }

  async function watch(p, v) {
    app.innerHTML = `<section class="watch"><video class="clip" playsinline disablepictureinpicture></video>
      <div class="alert" hidden><b>${t('มองที่หน้าจอ')}</b><span></span></div>
      <div class="quota" data-level="ok">${who(p)}
        <div class="meter"><div class="label"><span>${t('โควตาละสายตาที่เหลือ')}</span><span id="left"></span></div><div class="bar"><i></i></div></div>
        <div class="time"></div></div>
      <div class="target"><div class="dot"></div><h1>${t('มองจุดนี้ค้างไว้')}</h1><p><b>${esc(v.title)}</b></p><p>${t('ยืนดูจนจบและมองจอตลอด ถ้าละสายตาเกินโควตา ต้องเริ่มดูใหม่')}</p><p id="cal">${t('กำลังตั้งค่าสายตา')}</p></div></section>`;
    // วิดีโอที่ไม่อยู่ในหน้าเว็บจะถูกเบราว์เซอร์หยุดภาพ จึงต้องวางกล้องไว้ในหน้านี้ด้วย
    cam.classList.add('hidden-cam'); $('.watch').append(cam); await cam.play();
    const clip = $('.clip'), alertBox = $('.alert'), quota = $('.quota');
    clip.oncontextmenu = e => e.preventDefault();
    let file;
    try {
      file = await openClip(v.storage_path, +v.duration_sec, n => { const c = $('#cal'); if (c) c.textContent = t('กำลังเตรียมวิดีโอ {n}%', { n }); });
      if (!alive) return;
      clip.src = file.url;
      clip.load();

      let base = null, samples = [], began = Date.now();
      while (alive && !base) {
        const m = await gaze(cam);
        if (m) samples.push(m); else samples = [];
        $('#cal').textContent = t(m ? 'กำลังตั้งค่าสายตา' : 'ไม่พบใบหน้า ขยับมาอยู่หน้ากล้อง');
        if (samples.length > 25) samples.shift();
        if (Date.now() - began > 2000) base = calibrate(samples);
        if (!base && Date.now() - began > 30000) throw new Error('ตั้งค่าสายตาไม่สำเร็จ ให้ยืนตรงหน้าจอ เพิ่มแสง และถอดแว่นกันแดด');
        await sleep(40);
      }
      if (!alive) return;

      // ยืนยันตัวตนอีกครั้งก่อนเปิดคลิป กันการสลับคนหลังสแกน
      const now = await descriptor(cam);
      if (!now || distance(now.value, p.descriptor) > 0.55) throw new Error('ใบหน้าไม่ตรงกับคนที่สแกน กรุณาสแกนใหม่');
      const s = await rpc('training_start', { p_video_id: v.id, p_descriptor: now.value });
      if (s.employee_id !== p.employee_id) throw new Error('ใบหน้าไม่ตรงกับคนที่สแกน กรุณาสแกนใหม่');

      $('.target').remove();
      const meter = new AttentionMeter(+v.duration_sec, +v.max_away_pct);
      const allowed = v.duration_sec * v.max_away_pct / 100;
      let frame = cam.currentTime, frameAt = Date.now();
      let ended = false, fatal = null, wrong = 0, checkAt = Date.now() + 8000, checking = false;
      clip.onended = () => { ended = true; };
      clip.onerror = () => { file.forget(); fatal = 'เล่นวิดีโอไม่ได้ ไฟล์อาจเสียหรือเครื่องไม่รองรับ (แนะนำ MP4 H.264)'; };
      stream.getVideoTracks()[0].onended = () => { fatal = 'กล้องหลุด ตรวจสอบสายกล้อง'; };
      const vis = () => { if (document.hidden) clip.pause(); else if (!ended) clip.play().catch(() => {}); };
      document.addEventListener('visibilitychange', vis);
      try {
        await clip.play();
        while (alive && !ended && !fatal && !meter.over) {
          // กล้องต้องส่งภาพใหม่เสมอ ภาพค้างใช้ตัดสินผลไม่ได้
          if (cam.currentTime !== frame) { frame = cam.currentTime; frameAt = Date.now(); }
          else if (Date.now() - frameAt > 2000 && !document.hidden) { fatal = 'กล้องหยุดส่งภาพ ตรวจสอบกล้องแล้วเริ่มดูใหม่'; break; }
          if (cam.paused) cam.play().catch(() => {});
          const m = await gaze(cam);
          let reason = classify(m, base);
          if (wrong >= 2) reason = 'wrong_person';
          meter.update(clip.currentTime, reason);
          const left = Math.max(0, allowed - meter.away);
          alertBox.hidden = !meter.isAway;
          if (meter.isAway) alertBox.lastElementChild.textContent = t(REASON[reason] || '');
          quota.dataset.away = meter.isAway;
          quota.dataset.level = left <= 0 ? 'out' : left < allowed * 0.4 ? 'low' : 'ok';
          $('.bar i').style.transform = `scaleX(${allowed ? left / allowed : 0})`;
          $('#left').textContent = t('{n} วินาที', { n: left.toFixed(0) });
          $('.time').textContent = `${clock(clip.currentTime)} / ${clock(v.duration_sec)}`;
          if (!checking && m && Date.now() > checkAt) {
            checking = true;
            descriptor(cam).then(d => {
              if (d) wrong = distance(d.value, p.descriptor) > 0.6 ? wrong + 1 : 0;
            }).catch(() => {}).finally(() => { checking = false; checkAt = Date.now() + (wrong ? 1500 : 8000); });
          }
          await new Promise(r => setTimeout(r, 30));
        }
        if (!alive) return;
        if (ended) meter.update(+v.duration_sec, meter.isAway ? meter.reason : null);
        meter.close();
        const watched = ended ? +v.duration_sec : clip.currentTime;
        clip.pause();
        const r = await submit({ p_session_id: s.session_id, p_watched_sec: watched, p_away_sec: meter.away, p_events: meter.events });
        if (fatal) throw new Error(fatal);
        return r;
      } finally {
        document.removeEventListener('visibilitychange', vis);
        const track = stream.getVideoTracks()[0]; if (track) track.onended = null;
      }
    } finally {
      clip.pause(); clip.onerror = null; clip.removeAttribute('src'); clip.load(); file?.release();
      cam.classList.remove('hidden-cam');
    }
  }

  // ผลต้องไม่หายเพราะเน็ตหลุด: ส่งซ้ำจนกว่าจะสำเร็จ (เซิร์ฟเวอร์รับผลครั้งแรกเท่านั้น)
  async function submit(args) {
    for (let i = 0; ; i++) {
      try { return await rpc('training_finish', args); }
      catch (e) {
        if (!alive || i >= 40) throw e;
        const a = $('.alert'); a.hidden = false; a.firstElementChild.textContent = t('กำลังส่งผล'); a.lastElementChild.textContent = t(e.message);
        await sleep(3000);
      }
    }
  }

  // left = จำนวนคลิปที่เหลือหลังผ่าน, null = ไม่ผ่าน
  function result(p, r, left) {
    const ok = left !== null, more = ok && left > 0;
    // คลิปหยุดทันทีที่เกินเกณฑ์ ค่าจึงอาจปัดเศษลงมาเท่าเกณฑ์พอดี
    const rounded = Number(r.away_pct).toFixed(1), pct = r.status === 'failed' && +rounded <= +r.max_away_pct ? '>' + Number(r.max_away_pct) : rounded;
    app.innerHTML = `<section class="verdict ${ok ? 'ok' : 'no'}"><h1>${t(ok ? 'ผ่าน' : r.status === 'failed' ? 'ไม่ผ่าน' : 'ดูไม่จบ')}</h1>${who(p)}
      <p>${t('ละสายตา {a}% ของคลิป (เกณฑ์ไม่เกิน {b}%)', { a: pct, b: Number(r.max_away_pct) })}</p>
      ${ok && !more ? `<p>${t(r.can_enter ? 'ดูครบทุกคลิปแล้ว เข้าไลน์ได้' : 'มีคลิปใหม่เพิ่มเข้ามา สแกนใบหน้าเพื่อดูต่อ')}</p>${until(r)}` : ''}
      <p data-count="${more ? 'คลิปถัดไปเริ่มใน {n} วินาที' : ok ? 'กลับหน้าสแกนใน {n} วินาที' : 'ต้องดูซ้ำจนกว่าจะผ่าน เริ่มใหม่ใน {n} วินาที'}"></p>
      <div class="row"><button class="btn big" data-go="1">${t(more ? 'ดูคลิปถัดไป' : ok ? 'เสร็จสิ้น' : 'ดูใหม่เลย')}</button>${ok && !more ? '' : `<button class="btn big plain">${t('ออก')}</button>`}</div></section>`;
    return pause(ok && !more ? 10000 : 8000);
  }

  run();
  return () => { alive = false; cancel(); setLang('th', app); closeCamera(stream); wake?.release?.(); };
}
