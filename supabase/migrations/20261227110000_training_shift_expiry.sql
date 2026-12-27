-- ผลผ่านใช้ได้ถึงจบกะ: กะเช้า 08:00-20:00, กะดึก 20:00-08:00 (เวลาไทย)
-- ดูก่อนกะเริ่มไม่เกิน 3 ชั่วโมง (05:00-08:00 / 17:00-20:00) นับเป็นของกะถัดไป ตรงกับ scan_status ของระบบลงเวลา
create function public.training_valid_until(p_at timestamptz) returns timestamptz
language sql immutable set search_path to '' as $$
  select (date_trunc('day', x) + case when extract(hour from x) < 12 then interval '20 hours' else interval '32 hours' end)
         at time zone 'Asia/Bangkok'
  from (select (p_at at time zone 'Asia/Bangkok') + interval '3 hours' - interval '8 hours' as x) t
$$;

-- passed_at มีค่าเฉพาะเมื่อผลผ่านยังไม่หมดอายุ
create or replace function public.training_required(p_employee_id text)
returns table (video_id uuid, passed_at timestamptz)
language sql stable security definer set search_path to '' as $$
  select g.video_id, (select max(s.finished_at) from public.training_sessions s
                       where s.video_id = g.video_id and s.employee_id = g.employee_id and s.status = 'passed'
                         and public.training_valid_until(s.finished_at) > now())
  from public.training_targets(p_employee_id) g
$$;

-- เวลาที่สิทธิ์เข้าไลน์จะหมด (คลิปที่หมดก่อน) เป็น null ถ้ายังเข้าไม่ได้หรือไม่มีคลิปที่ต้องดู
create function public.training_access_until(p_employee_id text) returns timestamptz
language sql stable security definer set search_path to '' as $$
  select case when bool_and(r.passed_at is not null) then min(public.training_valid_until(r.passed_at)) end
  from public.training_required(p_employee_id) r
$$;

create or replace function public.training_identify(p_descriptor real[]) returns jsonb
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
    'can_enter', not exists (select 1 from public.training_required(e.id) r where r.passed_at is null),
    'valid_until', public.training_access_until(e.id));
end $$;

create or replace function public.training_finish(p_session_id uuid, p_watched_sec numeric, p_away_sec numeric, p_events jsonb)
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
    'can_enter', not exists (select 1 from public.training_required(s.employee_id) r where r.passed_at is null),
    'valid_until', public.training_access_until(s.employee_id));
end $$;

create or replace function public.training_employee_status() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(true);
  return (select coalesce(jsonb_agg(to_jsonb(t) order by t.line, t.id), '[]') from (
    select e.id, e.name, e.line, e.section, e.shift,
      exists (select 1 from public.face_profiles f where f.employee_id = e.id) as has_face,
      count(g.video_id)::int as required, count(p.video_id)::int as passed,
      count(g.video_id) = count(p.video_id) as can_enter,
      case when count(g.video_id) = count(p.video_id) then min(p.valid_until) end as valid_until,
      coalesce(jsonb_agg(v.title order by v.created_at) filter (where g.video_id is not null and p.video_id is null), '[]') as missing
    from public.employees e
    left join public.training_targets() g on g.employee_id = e.id
    left join public.training_videos v on v.id = g.video_id
    left join (select s.video_id, s.employee_id, public.training_valid_until(max(s.finished_at)) as valid_until
                 from public.training_sessions s
                where s.status = 'passed' and s.finished_at > now() - interval '15 hours' -- อายุยาวสุด 3 + 12 ชั่วโมง
                group by s.video_id, s.employee_id) p
      on p.video_id = g.video_id and p.employee_id = e.id and p.valid_until > now()
    where e.active group by e.id) t);
end $$;

revoke all on function public.training_valid_until(timestamptz) from public, anon, authenticated;
revoke all on function public.training_access_until(text) from public, anon, authenticated;
