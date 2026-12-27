import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rpc, asUser, ADMIN, KIOSK, STRANGER } from '../dev/demo-db.mjs';

const face = seed => Array.from({ length: 128 }, (_, i) => Math.sin(seed * 37 + i * seed) * 0.17);
const db = await createDb();
for (const [id, s] of [['T0001', 1], ['T0002', 2], ['T0003', 3]])
  await db.query('insert into public.face_profiles(employee_id, descriptor) values ($1, $2::extensions.vector)', [id, JSON.stringify(face(s))]);
const save = (over = {}) => rpc(db, ADMIN, 'training_save_video', { p_id: null, p_title: 'คลิป', p_description: '', p_storage_path: 'a.mp4',
  p_duration_sec: 100, p_max_away_pct: 15, p_audience: 'group', p_target_lines: ['4'], p_target_sections: [], p_employee_ids: [], p_active: true, ...over });
const video = await save();
// started: จำลองว่าเริ่มดูไปแล้วกี่วินาที
async function watch(started, watched, away, seed = 1) {
  const s = await rpc(db, KIOSK, 'training_start', { p_video_id: video, p_descriptor: face(seed) });
  await db.query(`update public.training_sessions set started_at = now() - make_interval(secs => $2) where id = $1`, [s.session_id, started]);
  return { ...await rpc(db, KIOSK, 'training_finish', { p_session_id: s.session_id, p_watched_sec: watched, p_away_sec: away, p_events: [] }), id: s.session_id };
}

test('คนที่ไม่ได้รับสิทธิ์เรียกใช้ไม่ได้', async () => {
  for (const uid of [null, STRANGER]) {
    await assert.rejects(rpc(db, uid, 'training_identify', { p_descriptor: face(1) }));
    await assert.rejects(rpc(db, uid, 'training_employee_status'));
    await assert.rejects(asUser(db, uid, tx => tx.query(`insert into storage.objects(bucket_id, name) values ('training-videos', 'x')`)));
  }
  await assert.rejects(rpc(db, KIOSK, 'training_admin_overview'));
  await assert.rejects(rpc(db, KIOSK, 'training_match', { p_descriptor: face(1) }));
  await assert.rejects(asUser(db, ADMIN, tx => tx.query('select * from public.training_sessions')));
  await assert.rejects(asUser(db, KIOSK, tx => tx.query(`insert into storage.objects(bucket_id, name) values ('training-videos', 'x')`)));
  await asUser(db, ADMIN, tx => tx.query(`insert into storage.objects(bucket_id, name) values ('training-videos', 'x')`));
});

test('ใบหน้าที่ไม่รู้จัก และคลิปตามไลน์', async () => {
  assert.equal((await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(9) })).found, false);
  const l4 = await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(1) });
  assert.equal(l4.employee_id, 'T0001'); assert.equal(l4.videos.length, 1); assert.equal(l4.can_enter, false);
  const l11 = await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(3) });
  assert.equal(l11.videos.length, 0); assert.equal(l11.can_enter, true);
});

test('เกณฑ์ 15%: เท่ากับ 15 ผ่าน, เกิน 15 ไม่ผ่าน', async () => {
  assert.equal((await watch(110, 100, 15.1, 2)).status, 'failed');
  assert.equal((await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(2) })).can_enter, false);
  const ok = await watch(110, 100, 15, 2);
  assert.equal(ok.status, 'passed'); assert.equal(ok.can_enter, true);
});

test('ดูไม่จบ จบเร็วเกินจริง หรือไม่ส่งเวลาละสายตา ไม่ผ่าน', async () => {
  assert.equal((await watch(110, 60, 0)).status, 'incomplete');
  assert.equal((await watch(5, 100, 0)).status, 'incomplete');
  assert.equal((await watch(110, 100, null)).status, 'failed');
});

test('ส่งผลซ้ำไม่เปลี่ยนผลเดิม', async () => {
  const s = await watch(110, 100, 50);
  const again = await rpc(db, KIOSK, 'training_finish', { p_session_id: s.id, p_watched_sec: 100, p_away_sec: 0, p_events: [] });
  assert.equal(again.status, 'failed');
  await assert.rejects(rpc(db, ADMIN, 'training_finish', { p_session_id: s.id, p_watched_sec: 100, p_away_sec: 0, p_events: [] }));
});

test('สิทธิ์หมดเมื่อจบกะ และดูก่อนกะเริ่มได้สิทธิ์กะถัดไป', async () => {
  const until = async t => (await db.query(`select to_char(public.training_valid_until($1::timestamptz) at time zone 'Asia/Bangkok', 'DD HH24:MI') r`, [`2026-12-10 ${t}+07`])).rows[0].r;
  for (const [at, end] of [['04:59', '10 08:00'], ['05:00', '10 20:00'], ['07:30', '10 20:00'], ['08:00', '10 20:00'], ['16:59', '10 20:00'],
    ['17:00', '11 08:00'], ['19:30', '11 08:00'], ['20:00', '11 08:00'], ['23:59', '11 08:00'], ['00:30', '10 08:00']]) assert.equal(await until(at), end, at);
  const look = () => rpc(db, KIOSK, 'training_identify', { p_descriptor: face(2) });
  const ok = await look(); assert.equal(ok.can_enter, true); assert.ok(new Date(ok.valid_until) > new Date());
  const row = async () => (await rpc(db, ADMIN, 'training_employee_status')).find(r => r.id === 'T0002');
  assert.equal(new Date((await row()).valid_until).getTime(), new Date(ok.valid_until).getTime());
  // ผ่านไว้เมื่อ 16 ชั่วโมงก่อน = คนละกะแน่นอน
  await db.exec(`update public.training_sessions set finished_at = finished_at - interval '16 hours' where employee_id = 'T0002' and status = 'passed'`);
  const old = await look(); assert.deepEqual([old.can_enter, old.valid_until, old.videos[0].passed_at], [false, null, null]);
  assert.deepEqual([(await row()).can_enter, (await row()).missing], [false, ['คลิป']]);
  await db.exec(`update public.training_sessions set finished_at = finished_at + interval '16 hours' where employee_id = 'T0002' and status = 'passed'`);
});

test('รายการจุดตรวจและเวลาหมดสิทธิ์รายคลิป', async () => {
  const st = await rpc(db, KIOSK, 'training_stations');
  const p = await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(2) });
  const v = p.videos.find(x => x.passed_at);
  assert.ok(st.some(s => s.id === v.id)); assert.ok(new Date(v.valid_until) > new Date());
  await assert.rejects(rpc(db, STRANGER, 'training_stations'));
});

test('กำหนดคลิปตามรหัสพนักงาน และแก้รายชื่อได้', async () => {
  const see = async seed => (await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(seed) })).videos.map(v => v.title);
  const kp = { p_title: 'Key process', p_audience: 'employees', p_target_lines: ['4'] };
  await assert.rejects(save({ ...kp, p_employee_ids: [] }), /อย่างน้อยหนึ่งคน/);
  await assert.rejects(save({ ...kp, p_employee_ids: ['T0003', 'X9'] }), /ไม่พบรหัสพนักงาน: X9/);
  await assert.rejects(save({ p_audience: 'group', p_target_lines: [] }), /อย่างน้อยหนึ่งรายการ/);
  const id = await save({ ...kp, p_employee_ids: ['T0003', ' T0003 '] });
  assert.deepEqual(await see(3), ['Key process']); assert.ok(!(await see(1)).includes('Key process'));
  const row = (await rpc(db, ADMIN, 'training_employee_status')).find(r => r.id === 'T0003');
  assert.deepEqual([row.required, row.passed, row.can_enter, row.missing], [1, 0, false, ['Key process']]);
  await save({ ...kp, p_id: id, p_employee_ids: ['T0001'] });
  assert.deepEqual(await see(3), []); assert.ok((await see(1)).includes('Key process'));
  assert.deepEqual((await rpc(db, ADMIN, 'training_admin_overview')).videos.find(v => v.id === id).employee_ids, ['T0001']);
  assert.deepEqual((await rpc(db, ADMIN, 'training_lookup', { p_ids: ['T0001', 'X9'] })).map(r => r.id), ['T0001']);
  await assert.rejects(rpc(db, KIOSK, 'training_lookup', { p_ids: ['T0001'] }));
  await save({ ...kp, p_id: id, p_employee_ids: ['T0001'], p_active: false });
  await save({ p_title: 'ทุกคน', p_audience: 'all' }).then(all => save({ p_id: all, p_title: 'ทุกคน', p_audience: 'all', p_active: false }));
});

test('สถานะพนักงาน ประวัติ และคลิปใหม่ปิดสิทธิ์จนกว่าจะดู', async () => {
  const st = Object.fromEntries((await rpc(db, ADMIN, 'training_employee_status')).map(r => [r.id, r]));
  assert.equal(st.T0002.can_enter, true); assert.equal(st.T0001.can_enter, false); assert.equal(st.T0003.required, 0);
  const h = await rpc(db, ADMIN, 'training_history', { p_from: '2000-01-01', p_to: '2100-01-01', p_search: 't0002' });
  assert.equal(h.length, 2);
  await save({ p_title: 'คลิปใหม่', p_target_lines: [], p_target_sections: ['后装-Final'] });
  assert.equal((await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(2) })).can_enter, false);
  assert.equal((await rpc(db, KIOSK, 'training_identify', { p_descriptor: face(3) })).can_enter, true);
});
