import { $, esc, clock, when, hhmm, lineLabel, toast, csv, STATUS, REASON } from './ui.js';
import { rpc, uploadVideo } from './api.js';

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
const targets = v => v.audience === 'all' ? 'พนักงานทุกคน' : v.audience === 'employees' ? `ระบุรหัส ${v.employee_ids.length} คน`
  : [v.target_lines.map(lineLabel).join(', '), v.target_sections.join(', ')].filter(Boolean).join(' / ');
const parseIds = s => [...new Set(s.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean))];
const fail = (box, e) => { box.innerHTML = `<p class="empty error">${esc(e.message)}</p>`; };

export async function videosView(app) {
  app.innerHTML = `<section class="admin"><div class="bar-row"><h1>วิดีโอที่ต้องดู</h1><button class="btn" id="add">เพิ่มวิดีโอ</button></div><div class="table"><p class="empty">กำลังโหลด</p></div><dialog></dialog></section>`;
  let data;
  const load = async () => {
    try { data = await rpc('training_admin_overview'); } catch (e) { return fail($('.table'), e); }
    $('.table').innerHTML = data.videos.length ? `<table><thead><tr><th>ชื่อ</th><th class="num">ความยาว</th><th class="num">ละสายตาได้</th><th>ผู้ที่ต้องดู</th><th>สถานะ</th><th></th></tr></thead><tbody>
      ${data.videos.map((v, i) => `<tr><td><b>${esc(v.title)}</b><br><span class="muted">${esc(v.description)}</span></td><td class="num">${clock(v.duration_sec)}</td><td class="num">${Number(v.max_away_pct)}%</td>
        <td>${esc(targets(v))}</td><td><span class="state ${v.active ? 'ok' : 'wait'}">${v.active ? 'ใช้งาน' : 'ปิดอยู่'}</span></td><td><button class="btn plain" data-i="${i}">แก้ไข</button></td></tr>`).join('')}</tbody></table>`
      : `<p class="empty">ยังไม่มีวิดีโอ กด “เพิ่มวิดีโอ” เพื่อเริ่ม</p>`;
  };
  const checks = (name, all, on, label = x => x) => `<div class="checks">${[...new Set([...all, ...on])].map(x => `<label><input type="checkbox" name="${name}" value="${esc(x)}" ${on.includes(x) ? 'checked' : ''}>${esc(label(x))}</label>`).join('')}</div>`;
  const numeric = a => [...a].sort((x, y) => x.localeCompare(y, 'th', { numeric: true }));

  function edit(v) {
    const d = $('dialog');
    d.innerHTML = `<form><h2>${v ? 'แก้ไขวิดีโอ' : 'เพิ่มวิดีโอ'}</h2>
      ${v ? '' : '<label>ไฟล์วิดีโอ (แนะนำ MP4 H.264)<input type="file" name="file" accept="video/mp4,video/webm,video/quicktime" required></label>'}
      <label>ชื่อ<input name="title" required maxlength="200" value="${esc(v?.title)}"></label>
      <label>รายละเอียด<textarea name="description" rows="2">${esc(v?.description)}</textarea></label>
      <label>ละสายตาได้ไม่เกิน (% ของความยาวคลิป)<input type="number" name="pct" min="0" max="100" step="0.5" required value="${Number(v?.max_away_pct ?? 15)}"></label>
      <fieldset><legend>ใครต้องดูคลิปนี้</legend>
        <div class="checks">${[['employees', 'ระบุรหัสพนักงาน (เช่น Key process)'], ['group', 'ตามไลน์และ section'], ['all', 'พนักงานทุกคน']].map(([k, x]) => `<label><input type="radio" name="audience" value="${k}" ${(v?.audience || 'employees') === k ? 'checked' : ''}>${x}</label>`).join('')}</div>
        <div data-for="employees"><label>รหัสพนักงาน<textarea name="ids" rows="4" placeholder="วางจาก Excel ได้ บรรทัดละหนึ่งรหัส หรือคั่นด้วยจุลภาค">${esc((v?.employee_ids || []).join('\n'))}</textarea></label><div class="found" aria-live="polite"></div></div>
        <div data-for="group"><b>ไลน์</b> <span class="muted">ไม่เลือก = ทุกไลน์</span>${checks('lines', numeric(data.lines), v?.target_lines || [], lineLabel)}
          <b>Section</b> <span class="muted">ไม่เลือก = ทุก section</span>${checks('sections', data.sections, v?.target_sections || [])}</div>
      </fieldset>
      <label class="check"><input type="checkbox" name="active" ${v?.active === false ? '' : 'checked'}>ใช้งาน (ต้องดูคลิปนี้ให้ผ่านก่อนเข้าไลน์)</label>
      <progress max="1" value="0" hidden></progress><p class="error" role="alert"></p>
      <div class="actions"><button type="button" class="btn plain" data-close>ยกเลิก</button><button class="btn">บันทึก</button></div></form>`;
    d.showModal();
    $('[data-close]', d).onclick = () => d.close();
    const form = $('form', d), found = $('.found', d);
    let turn = 0, timer;
    const sync = () => d.querySelectorAll('[data-for]').forEach(x => { x.hidden = x.dataset.for !== form.elements.audience.value; });
    // แสดงชื่อจากรหัสทันที เพื่อให้เห็นรหัสที่พิมพ์ผิดก่อนบันทึก
    const look = async () => {
      const ids = parseIds(form.elements.ids.value), n = ++turn;
      if (!ids.length) { found.innerHTML = ''; return; }
      try {
        const people = await rpc('training_lookup', { p_ids: ids }); if (n !== turn) return;
        const ok = new Set(people.map(p => p.id)), bad = ids.filter(i => !ok.has(i));
        found.innerHTML = `<b>พบ ${people.length} คน</b>${bad.length ? `<p class="error">ไม่พบรหัส: ${esc(bad.join(', '))}</p>` : ''}<ul>${people.map(p => `<li>${esc(p.id)} ${esc(p.name)} <span class="muted">${esc(lineLabel(p.line))}${p.has_face ? '' : ', ยังไม่มีข้อมูลใบหน้า'}${p.active ? '' : ', ไม่ได้ทำงานแล้ว'}</span></li>`).join('')}</ul>`;
      } catch (e) { if (n === turn) found.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
    };
    form.onchange = sync; sync(); look();
    form.elements.ids.oninput = () => { clearTimeout(timer); timer = setTimeout(look, 350); };
    form.onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target), save = $('.actions .btn:last-child', d), bar = $('progress', d);
      save.disabled = true; $('[role=alert]', d).textContent = '';
      try {
        const audience = f.get('audience'), ids = audience === 'employees' ? parseIds(f.get('ids')) : [];
        // ตรวจก่อนอัปโหลด จะได้ไม่ต้องรอไฟล์ใหญ่แล้วค่อยรู้ว่ารหัสผิด
        if (audience === 'employees') {
          if (!ids.length) throw new Error('ใส่รหัสพนักงานอย่างน้อยหนึ่งคน');
          const ok = new Set((await rpc('training_lookup', { p_ids: ids })).map(p => p.id)), bad = ids.filter(i => !ok.has(i));
          if (bad.length) throw new Error('ไม่พบรหัสพนักงาน: ' + bad.join(', '));
        }
        if (audience === 'group' && !f.getAll('lines').length && !f.getAll('sections').length) throw new Error('เลือกไลน์หรือ section อย่างน้อยหนึ่งรายการ');
        let path = v?.storage_path, duration = v?.duration_sec;
        if (!v) {
          duration = await readDuration(f.get('file'));
          bar.hidden = false; path = await uploadVideo(f.get('file'), x => { bar.value = x; });
        }
        await rpc('training_save_video', { p_id: v?.id ?? null, p_title: f.get('title'), p_description: f.get('description'), p_storage_path: path, p_duration_sec: duration,
          p_max_away_pct: +f.get('pct'), p_audience: audience, p_target_lines: f.getAll('lines'), p_target_sections: f.getAll('sections'), p_employee_ids: ids, p_active: f.has('active') });
        d.close(); toast('บันทึกแล้ว'); load();
      } catch (err) { $('[role=alert]', d).textContent = err.message; save.disabled = false; bar.hidden = true; }
    };
  }
  $('#add').onclick = () => data && edit(null);
  $('.table').onclick = e => { const b = e.target.closest('[data-i]'); if (b) edit(data.videos[b.dataset.i]); };
  await load();
}

function readDuration(file) {
  return new Promise((ok, no) => {
    const v = document.createElement('video'), url = URL.createObjectURL(file);
    const bad = () => { URL.revokeObjectURL(url); no(new Error('เบราว์เซอร์เล่นไฟล์นี้ไม่ได้ แปลงเป็น MP4 (H.264) แล้วลองใหม่')); };
    v.preload = 'metadata'; v.onerror = bad;
    v.onloadedmetadata = () => { if (!isFinite(v.duration) || !v.duration || !v.videoWidth) return bad(); URL.revokeObjectURL(url); ok(+v.duration.toFixed(2)); };
    v.src = url;
  });
}

const access = r => !r.required ? 'ไม่ต้องดู' : r.can_enter ? 'เข้าได้' : 'ยังเข้าไม่ได้';
export async function peopleView(app) {
  app.innerHTML = `<section class="admin"><div class="bar-row"><div><h1>สิทธิ์เข้าไลน์</h1><p class="muted" id="sum"></p></div>
    <label>ไลน์<select id="line"><option value="*">ทุกไลน์</option></select></label>
    <label>สถานะ<select id="st"><option value="req">คนที่ต้องดู</option><option value="no">ยังเข้าไม่ได้</option><option value="ok">เข้าได้</option><option value="face">ต้องดู แต่ยังไม่มีข้อมูลใบหน้า</option><option value="">พนักงานทุกคน</option></select></label>
    <label>ค้นหา<input id="q" type="search" placeholder="รหัส ชื่อ หรือคลิปที่ค้าง"></label><button class="btn plain" id="csv">ดาวน์โหลด CSV</button></div><div class="table"><p class="empty">กำลังโหลด</p></div></section>`;
  let rows, shown = [];
  try { rows = await rpc('training_employee_status'); } catch (e) { return fail($('.table'), e); }
  if (!$('#line')) return;
  [...new Set(rows.map(r => r.line || ''))].sort((a, b) => a.localeCompare(b, 'th', { numeric: true })).forEach(l => $('#line').add(new Option(lineLabel(l), l)));
  const draw = () => {
    const l = $('#line').value, st = $('#st').value, q = $('#q').value.trim().toLowerCase();
    shown = rows.filter(r => (l === '*' || (r.line || '') === l) && (!st || (r.required > 0 && (st === 'req' || (st === 'face' ? !r.has_face : r.can_enter === (st === 'ok'))))) && (!q || (r.id + ' ' + r.name + ' ' + r.missing.join(' ')).toLowerCase().includes(q)));
    $('#sum').textContent = `ผ่านครบ ${shown.filter(r => r.required && r.can_enter).length} จาก ${shown.filter(r => r.required).length} คนที่ต้องดู`;
    $('.table').innerHTML = shown.length ? `<table><thead><tr><th>รหัส</th><th>ชื่อ</th><th>ไลน์</th><th>Section</th><th>กะ</th><th class="num">ผ่านในกะนี้</th><th>คลิปที่ยังค้าง</th><th>สถานะ</th></tr></thead><tbody>${shown.map(r => `<tr><td>${esc(r.id)}</td><td>${esc(r.name)}${r.has_face ? '' : '<br><span class="muted">ยังไม่มีข้อมูลใบหน้า</span>'}</td><td>${esc(lineLabel(r.line))}</td><td>${esc(r.section)}</td><td>${esc(r.shift)}</td><td class="num">${r.passed}/${r.required}</td><td>${r.missing.map(esc).join('<br>')}</td><td>${r.required ? `<span class="state ${r.can_enter ? 'ok' : 'no'}">${access(r)}</span>` : `<span class="muted">${access(r)}</span>`}${r.valid_until ? `<br><span class="muted">ถึง ${hhmm(r.valid_until)} น.</span>` : ''}</td></tr>`).join('')}</tbody></table>` : `<p class="empty">ไม่มีพนักงานตามเงื่อนไขนี้</p>`;
  };
  ['line', 'st', 'q'].forEach(id => $('#' + id).oninput = draw);
  $('#csv').onclick = () => csv(`line-access-${today()}.csv`, ['รหัส', 'ชื่อ', 'ไลน์', 'Section', 'กะ', 'ดูผ่าน', 'ต้องดู', 'คลิปที่ยังค้าง', 'มีข้อมูลใบหน้า', 'สถานะ', 'ใช้ได้ถึง'], shown.map(r => [r.id, r.name, r.line, r.section, r.shift, r.passed, r.required, r.missing.join(' | '), r.has_face ? 'มี' : 'ไม่มี', access(r), when(r.valid_until)]));
  draw();
}

export async function historyView(app) {
  app.innerHTML = `<section class="admin"><div class="bar-row"><h1>ประวัติการดู</h1><label>ตั้งแต่<input type="date" id="from" value="${today()}"></label><label>ถึง<input type="date" id="to" value="${today()}"></label>
    <label>ค้นหา<input id="q" type="search" placeholder="รหัส ชื่อ หรือคลิป"></label><button class="btn plain" id="csv">ดาวน์โหลด CSV</button></div><div class="table"></div></section>`;
  let rows = [], turn = 0, timer;
  const load = async () => {
    const n = ++turn;
    try { const r = await rpc('training_history', { p_from: $('#from').value || today(), p_to: $('#to').value || today(), p_search: $('#q').value, p_limit: 1000 }); if (n !== turn || !$('.table')) return; rows = r; }
    catch (e) { return $('.table') && fail($('.table'), e); }
    $('.table').innerHTML = rows.length ? `<table><thead><tr><th>เวลา</th><th>พนักงาน</th><th>ไลน์</th><th>วิดีโอ</th><th class="num">ดูไป</th><th class="num">ละสายตา</th><th>ผล</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(when(r.started_at))}</td><td><b>${esc(r.name)}</b><br><span class="muted">${esc(r.employee_id)}</span></td><td>${esc(lineLabel(r.line))}</td><td>${esc(r.title)}</td><td class="num">${clock(r.watched_sec || 0)} / ${clock(r.duration_sec)}</td>
      <td class="num">${r.away_pct == null ? '' : `${Number(r.away_pct).toFixed(1)}%`}${r.away_events.length ? `<details><summary>${r.away_events.length} ช่วง</summary>${r.away_events.map(e => `${clock(e.from)} ถึง ${clock(e.to)} ${esc(REASON[e.reason] || e.reason)}`).join('<br>')}</details>` : ''}</td>
      <td><span class="state ${STATUS[r.status][1]}">${STATUS[r.status][0]}</span></td></tr>`).join('')}</tbody></table>` : `<p class="empty">ไม่มีประวัติในช่วงนี้ ลองขยายช่วงวันที่</p>`;
    if (rows.length === 1000) toast('แสดงเฉพาะ 1,000 รายการล่าสุด ลดช่วงวันที่เพื่อดูให้ครบ');
  };
  $('#from').onchange = $('#to').onchange = load;
  $('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
  $('#csv').onclick = () => csv(`training-history-${today()}.csv`, ['เริ่มดู', 'รหัส', 'ชื่อ', 'ไลน์', 'Section', 'วิดีโอ', 'ความยาว (วินาที)', 'ดูไป (วินาที)', 'ละสายตา (วินาที)', 'ละสายตา (%)', 'เกณฑ์ (%)', 'ผล'], rows.map(r => [when(r.started_at), r.employee_id, r.name, r.line, r.section, r.title, r.duration_sec, r.watched_sec, r.away_sec, r.away_pct, r.max_away_pct, STATUS[r.status][0]]));
  await load();
}
