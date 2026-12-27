-- Must-do Training
-- เพิ่มตารางใหม่ 3 ตาราง + ฟังก์ชัน training_* + bucket เก็บวิดีโอ
-- ไม่แก้ไขตารางหรือฟังก์ชันเดิมของระบบลงเวลา (อ่าน employees และเรียก best_face เท่านั้น)

-- ---------- ตาราง ----------
create table public.training_staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'kiosk')),
  created_at timestamptz not null default now()
);

create table public.training_videos (
  id uuid primary key default gen_random_uuid(),
  title text not null check (trim(title) <> ''),
  description text not null default '',
  storage_path text not null,
  duration_sec numeric not null check (duration_sec > 0),
  max_away_pct numeric not null default 15 check (max_away_pct between 0 and 100),
  target_lines text[] not null default '{}',     -- ว่าง = ทุกไลน์
  target_sections text[] not null default '{}',  -- ว่าง = ทุก section
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.training_sessions (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.training_videos(id),
  employee_id text not null references public.employees(id),
  status text not null default 'in_progress' check (status in ('in_progress', 'passed', 'failed', 'incomplete')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_sec numeric not null,
  max_away_pct numeric not null,
  watched_sec numeric,
  away_sec numeric,
  away_pct numeric,
  away_events jsonb not null default '[]',
  match_distance real,
  kiosk_user uuid not null
);
create index training_sessions_employee_idx on public.training_sessions (employee_id, video_id, status);
create index training_sessions_started_idx on public.training_sessions (started_at desc);
create index training_sessions_video_idx on public.training_sessions (video_id);

-- เข้าถึงตารางตรงไม่ได้ ต้องผ่านฟังก์ชันด้านล่างเท่านั้น
alter table public.training_staff enable row level security;
alter table public.training_videos enable row level security;
alter table public.training_sessions enable row level security;
revoke all on public.training_staff, public.training_videos, public.training_sessions from anon, authenticated;

-- ---------- สิทธิ์ ----------
create function public.training_role() returns text
language sql stable security definer set search_path to '' as $$
  select role from public.training_staff where user_id = auth.uid()
$$;

create function public.training_require(p_admin boolean) returns void
language plpgsql stable security definer set search_path to '' as $$
declare r text := public.training_role();
begin
  if r is null or (p_admin and r <> 'admin') then
    raise exception 'บัญชีนี้ไม่มีสิทธิ์ใช้งานส่วนนี้' using errcode = '42501';
  end if;
end $$;

-- ---------- ภายใน ----------
create function public.training_match(p_descriptor real[])
returns table (employee_id text, distance real)
language plpgsql stable security definer set search_path to '' as $$
declare thr real;
begin
  if array_length(p_descriptor, 1) is distinct from 128 then return; end if;
  select (value #>> '{}')::real into thr from public.settings where key = 'match_threshold';
  return query select b.employee_id, b.distance from public.best_face(p_descriptor) b
    where b.distance < coalesce(thr, 0.45);
end $$;

create function public.training_required(p_employee_id text)
returns table (video_id uuid, passed_at timestamptz)
language sql stable security definer set search_path to '' as $$
  select v.id, (select max(s.finished_at) from public.training_sessions s
                 where s.video_id = v.id and s.employee_id = e.id and s.status = 'passed')
  from public.employees e
  join public.training_videos v on v.active
   and (v.target_lines = '{}' or e.line = any (v.target_lines))
   and (v.target_sections = '{}' or e.section = any (v.target_sections))
  where e.id = p_employee_id
$$;

-- ---------- เครื่องดูวิดีโอ / จุดตรวจหน้าไลน์ ----------
create function public.training_identify(p_descriptor real[]) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare m record; e record; vids jsonb;
begin
  perform public.training_require(false);
  select * into m from public.training_match(p_descriptor);
  if m.employee_id is null then return jsonb_build_object('found', false); end if;
  select * into e from public.employees where id = m.employee_id;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', v.id, 'title', v.title, 'description', v.description, 'storage_path', v.storage_path,
      'duration_sec', v.duration_sec, 'max_away_pct', v.max_away_pct, 'passed_at', r.passed_at)
      order by (r.passed_at is not null), v.created_at), '[]')
    into vids
    from public.training_required(e.id) r join public.training_videos v on v.id = r.video_id;
  return jsonb_build_object('found', true, 'employee_id', e.id, 'name', e.name, 'line', e.line,
    'section', e.section, 'distance', m.distance, 'videos', vids,
    'can_enter', not exists (select 1 from public.training_required(e.id) r where r.passed_at is null));
end $$;

create function public.training_start(p_video_id uuid, p_descriptor real[]) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare m record; v record; sid uuid;
begin
  perform public.training_require(false);
  select * into m from public.training_match(p_descriptor);
  if m.employee_id is null then raise exception 'ไม่รู้จักใบหน้านี้ กรุณาสแกนใหม่'; end if;
  select * into v from public.training_videos where id = p_video_id and active;
  if v.id is null then raise exception 'วิดีโอนี้ถูกปิดใช้งานแล้ว'; end if;
  insert into public.training_sessions (video_id, employee_id, duration_sec, max_away_pct, match_distance, kiosk_user)
  values (v.id, m.employee_id, v.duration_sec, v.max_away_pct, m.distance, auth.uid())
  returning id into sid;
  return jsonb_build_object('session_id', sid, 'employee_id', m.employee_id);
end $$;

-- เซิร์ฟเวอร์เป็นผู้ตัดสินผล: เกินเกณฑ์ = failed, ดูไม่จบหรือจบเร็วกว่าความยาวคลิป = incomplete
create function public.training_finish(p_session_id uuid, p_watched_sec numeric, p_away_sec numeric, p_events jsonb)
returns jsonb
language plpgsql security definer set search_path to '' as $$
declare s record; w numeric; a numeric; pct numeric; st text;
begin
  perform public.training_require(false);
  select * into s from public.training_sessions where id = p_session_id and kiosk_user = auth.uid() for update;
  if s.id is null then raise exception 'ไม่พบรอบการดูนี้'; end if;
  if s.status = 'in_progress' then
    w := least(greatest(coalesce(p_watched_sec, 0), 0), s.duration_sec);
    a := least(greatest(coalesce(p_away_sec, s.duration_sec), 0), s.duration_sec);
    pct := a / s.duration_sec * 100;
    st := case
      when pct > s.max_away_pct then 'failed'
      when w < s.duration_sec * 0.97
        or extract(epoch from now() - s.started_at) < s.duration_sec * 0.95 then 'incomplete'
      else 'passed' end;
    update public.training_sessions set status = st, finished_at = now(), watched_sec = round(w, 1),
      away_sec = round(a, 1), away_pct = round(pct, 2),
      away_events = case when jsonb_typeof(p_events) = 'array' and jsonb_array_length(p_events) <= 500
                         then p_events else '[]'::jsonb end
      where id = s.id returning * into s;
  end if;
  return jsonb_build_object('status', s.status, 'away_sec', s.away_sec, 'away_pct', s.away_pct,
    'max_away_pct', s.max_away_pct, 'watched_sec', s.watched_sec,
    'can_enter', not exists (select 1 from public.training_required(s.employee_id) r where r.passed_at is null));
end $$;

-- ---------- ผู้ดูแล ----------
create function public.training_admin_overview() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(true);
  return jsonb_build_object(
    'videos', (select coalesce(jsonb_agg(to_jsonb(v) order by v.created_at desc), '[]') from public.training_videos v),
    'lines', (select coalesce(jsonb_agg(x order by x), '[]') from
      (select distinct line x from public.employees where active and trim(coalesce(line, '')) <> '') t),
    'sections', (select coalesce(jsonb_agg(x order by x), '[]') from
      (select distinct section x from public.employees where active and trim(coalesce(section, '')) <> '') t));
end $$;

create function public.training_save_video(
  p_id uuid, p_title text, p_description text, p_storage_path text, p_duration_sec numeric,
  p_max_away_pct numeric, p_target_lines text[], p_target_sections text[], p_active boolean) returns uuid
language plpgsql security definer set search_path to '' as $$
declare vid uuid;
begin
  perform public.training_require(true);
  if p_id is null then
    insert into public.training_videos (title, description, storage_path, duration_sec, max_away_pct,
      target_lines, target_sections, active, created_by)
    values (trim(p_title), coalesce(p_description, ''), p_storage_path, p_duration_sec, p_max_away_pct,
      coalesce(p_target_lines, '{}'), coalesce(p_target_sections, '{}'), p_active, auth.uid())
    returning id into vid;
  else
    -- เปลี่ยนไฟล์วิดีโอของรายการเดิมไม่ได้ เพื่อให้ประวัติตรงกับคลิปที่ดูจริง
    update public.training_videos set title = trim(p_title), description = coalesce(p_description, ''),
      max_away_pct = p_max_away_pct, target_lines = coalesce(p_target_lines, '{}'),
      target_sections = coalesce(p_target_sections, '{}'), active = p_active
    where id = p_id returning id into vid;
    if vid is null then raise exception 'ไม่พบวิดีโอนี้'; end if;
  end if;
  return vid;
end $$;

create function public.training_employee_status() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(true);
  return (select coalesce(jsonb_agg(to_jsonb(t) order by t.line, t.id), '[]') from (
    select e.id, e.name, e.line, e.section, e.shift,
      exists (select 1 from public.face_profiles f where f.employee_id = e.id) as has_face,
      count(v.id)::int as required, count(p.video_id)::int as passed,
      count(v.id) = count(p.video_id) as can_enter
    from public.employees e
    left join public.training_videos v on v.active
      and (v.target_lines = '{}' or e.line = any (v.target_lines))
      and (v.target_sections = '{}' or e.section = any (v.target_sections))
    left join (select distinct video_id, employee_id from public.training_sessions where status = 'passed') p
      on p.video_id = v.id and p.employee_id = e.id
    where e.active group by e.id) t);
end $$;

create function public.training_history(p_from date, p_to date, p_search text, p_limit int default 1000) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare q text := lower(trim(coalesce(p_search, '')));
begin
  perform public.training_require(true);
  return (select coalesce(jsonb_agg(to_jsonb(t) order by t.started_at desc), '[]') from (
    select s.id, s.employee_id, e.name, e.line, e.section, v.title, s.started_at, s.finished_at,
      -- รอบที่เริ่มแล้วไม่เคยส่งผล ถือว่าดูไม่จบ
      case when s.status = 'in_progress' and now() > s.started_at + make_interval(secs => s.duration_sec::float8 * 2 + 600)
           then 'incomplete' else s.status end as status,
      s.duration_sec, s.watched_sec, s.away_sec, s.away_pct, s.max_away_pct, s.away_events
    from public.training_sessions s
    join public.employees e on e.id = s.employee_id
    join public.training_videos v on v.id = s.video_id
    where (s.started_at at time zone 'Asia/Bangkok')::date between p_from and p_to
      and (q = '' or position(q in lower(e.id)) > 0 or position(q in lower(e.name)) > 0
           or position(q in lower(v.title)) > 0)
    order by s.started_at desc limit least(greatest(p_limit, 1), 5000)) t);
end $$;

-- ---------- สิทธิ์เรียกฟังก์ชัน: เฉพาะผู้ที่ล็อกอิน (และแต่ละฟังก์ชันตรวจ role อีกชั้น) ----------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure::text sig, p.proname from pg_proc p
            join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'training\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not in ('training_match', 'training_required', 'training_require') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- ---------- ที่เก็บไฟล์วิดีโอ (private) ----------
insert into storage.buckets (id, name, public) values ('training-videos', 'training-videos', false);

create policy "training staff read videos" on storage.objects for select to authenticated
  using (bucket_id = 'training-videos' and public.training_role() is not null);
create policy "training admin upload videos" on storage.objects for insert to authenticated
  with check (bucket_id = 'training-videos' and public.training_role() = 'admin');
