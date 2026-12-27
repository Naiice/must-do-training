// ฐานข้อมูลจำลองในหน่วยความจำ: โครงสร้างเดิมของระบบลงเวลา + migration จริงของโปรเจกต์นี้
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { readFileSync, readdirSync } from 'node:fs';

export const ADMIN = '00000000-0000-0000-0000-00000000000a';
export const KIOSK = '00000000-0000-0000-0000-00000000000b';
export const STRANGER = '00000000-0000-0000-0000-00000000000c';

export async function createDb() {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage; create schema extensions;
    create extension vector schema extensions;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table storage.buckets (id text primary key, name text, public boolean);
    create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    grant usage on schema auth, storage, public, extensions to anon, authenticated;
    grant select, insert on storage.objects to authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;

    create table public.employees (id text primary key, name text not null, line text, shift text, section text,
      active boolean not null default true, updated_at timestamptz not null default now());
    create table public.face_profiles (id bigint generated always as identity primary key,
      employee_id text not null references public.employees(id), descriptor extensions.vector(128) not null,
      created_at timestamptz not null default now());
    create table public.settings (key text primary key, value jsonb not null);
    alter table public.employees enable row level security;
    alter table public.face_profiles enable row level security;
    alter table public.settings enable row level security;
    insert into public.settings values ('match_threshold', '0.45');
    create function public.best_face(p_descriptor real[])
    returns table(employee_id text, name text, distance real) language sql stable security definer set search_path to '' as $$
      select e.id, e.name, (f.descriptor operator(extensions.<->) p_descriptor::extensions.vector(128))::real
      from public.face_profiles f join public.employees e on e.id = f.employee_id where e.active
      order by f.descriptor operator(extensions.<->) p_descriptor::extensions.vector(128) limit 1 $$;
    revoke all on function public.best_face(real[]) from public, anon, authenticated;

    insert into auth.users values ('${ADMIN}', 'admin@demo.test'), ('${KIOSK}', 'kiosk@demo.test'), ('${STRANGER}', 'x@demo.test');
    insert into public.employees (id, name, line, shift, section) values
      ('T0001', 'พนักงานทดลอง หนึ่ง', '4', 'A', '前装-Input'),
      ('T0002', 'พนักงานทดลอง สอง', '4', 'B', '后装-Final'),
      ('T0003', 'พนักงานทดลอง สาม', '11', 'A', '装配-Middle');
  `);
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  await db.exec(`insert into public.training_staff values ('${ADMIN}', 'admin'), ('${KIOSK}', 'kiosk')`);
  return db;
}

// เรียกในสิทธิ์ของผู้ใช้จริงแบบเดียวกับ PostgREST
export function asUser(db, uid, fn) {
  return db.transaction(async tx => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`);
    return fn(tx);
  });
}

export async function rpc(db, uid, name, args = {}) {
  const { rows } = await db.query(
    `select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) with ordinality u(t, o) order by o) as types
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [name]);
  if (!rows.length) throw Object.assign(new Error('function not found'), { code: 'PGRST202' });
  const params = [], parts = [];
  for (const [key, value] of Object.entries(args)) {
    const type = rows[0].types[rows[0].names.indexOf(key)];
    if (!type) throw new Error('unknown argument ' + key);
    const isArray = type.endsWith('[]');
    params.push(value == null ? null : isArray || type === 'jsonb' ? JSON.stringify(value) : String(value));
    const n = '$' + params.length;
    parts.push(`${key} => ` + (isArray && value != null
      ? `array(select x::${type.slice(0, -2)} from jsonb_array_elements_text(${n}::text::jsonb) x)` : `${n}::text::${type}`));
  }
  const res = await asUser(db, uid, tx => tx.query(`select public.${name}(${parts.join(', ')}) as r`, params));
  return res.rows[0].r;
}
