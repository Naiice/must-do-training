// โหมดทดลอง: จำลอง Supabase ทั้งหมดในหน่วยความจำ ไม่แตะฐานข้อมูลจริง ปิดแล้วข้อมูลหาย
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createDb, rpc, asUser, ADMIN, KIOSK } from './demo-db.mjs';
import { serveStatic } from './static-server.mjs';

const PASSWORD = 'demo-only', port = +process.env.PORT || 4174, origin = `http://localhost:${port}`;
const users = { 'admin@demo.test': ADMIN, 'kiosk@demo.test': KIOSK };
const db = await createDb(), tokens = new Map(), files = new Map(), signed = new Map();
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const body = async q => { const c = []; for await (const x of q) c.push(x); return Buffer.concat(c); };
const json = (s, code, o) => s.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o ?? null));

http.createServer(async (q, s) => {
  const url = new URL(q.url, origin), p = url.pathname;
  const uid = tokens.get((q.headers.authorization || '').replace('Bearer ', '')) || null;
  try {
    if (p === '/config.js') return s.writeHead(200, { 'content-type': 'text/javascript' }).end(`window.TRAINING_CONFIG = ${JSON.stringify({ supabaseUrl: origin, supabaseKey: 'demo', registerUrl: '', demo: { email: 'admin@demo.test', password: PASSWORD } })};`);
    if (p === '/auth/v1/token') {
      const b = JSON.parse(await body(q)), id = users[b.email];
      if (!id || b.password !== PASSWORD) return json(s, 400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      const exp = Math.floor(Date.now() / 1000) + 86400, t = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp, jti: randomUUID() })}.demo`;
      tokens.set(t, id);
      return json(s, 200, { access_token: t, token_type: 'bearer', expires_in: 86400, expires_at: exp, refresh_token: randomUUID(), user: { id, email: b.email, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } });
    }
    if (p === '/auth/v1/logout') return s.writeHead(204).end();
    if (p.startsWith('/rest/v1/rpc/')) {
      const name = p.split('/').pop(), args = JSON.parse(await body(q) || '{}');
      if (name === 'demo_enroll') {
        await db.query(`delete from public.face_profiles`);
        await db.query(`insert into public.face_profiles(employee_id, descriptor) values ('T0001', $1::extensions.vector)`, [JSON.stringify(args.p_descriptor)]);
        return json(s, 200, true);
      }
      return json(s, 200, await rpc(db, uid, name, args));
    }
    let m;
    if ((m = p.match(/^\/storage\/v1\/object\/sign\/training-videos\/(.+)$/))) {
      if (q.method === 'POST') {
        await body(q);
        const r = await asUser(db, uid, tx => tx.query(`select 1 from storage.objects where bucket_id = 'training-videos' and name = $1`, [m[1]]));
        if (!r.rows.length) return json(s, 400, { statusCode: '404', message: 'Object not found' });
        const t = randomUUID(); signed.set(t, m[1]);
        return json(s, 200, { signedURL: `/object/sign/training-videos/${m[1]}?token=${t}` });
      }
      const f = files.get(signed.get(url.searchParams.get('token')));
      if (!f) return json(s, 400, { message: 'invalid token' });
      const r = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = r ? +r[1] : 0, z = r && r[2] ? Math.min(+r[2], f.data.length - 1) : f.data.length - 1;
      return s.writeHead(r ? 206 : 200, { 'content-type': f.type, 'accept-ranges': 'bytes', 'content-length': z - a + 1, ...(r && { 'content-range': `bytes ${a}-${z}/${f.data.length}` }) }).end(f.data.subarray(a, z + 1));
    }
    if (q.method === 'POST' && (m = p.match(/^\/storage\/v1\/object\/training-videos\/(.+)$/))) {
      const data = await body(q);
      await asUser(db, uid, tx => tx.query(`insert into storage.objects(bucket_id, name) values ('training-videos', $1)`, [m[1]]));
      files.set(m[1], { data, type: q.headers['content-type'] });
      return json(s, 200, { Key: m[1] });
    }
    await serveStatic(q, s);
  } catch (e) { json(s, e.code === '42501' ? 403 : 400, { code: e.code || 'P0001', message: e.message }); }
}).listen(port, '127.0.0.1', () => console.log(`โหมดทดลอง: ${origin}`));
