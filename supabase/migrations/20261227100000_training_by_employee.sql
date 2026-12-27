-- กำหนดวิดีโอเป็นรายรหัสพนักงาน (เช่น Key process)
-- แตะเฉพาะของระบบ training_* ไม่แก้ตารางหรือฟังก์ชันของระบบลงเวลา

-- all = ทุกคน, group = ตามไลน์/section, employees = เฉพาะรหัสที่ระบุ
alter table public.training_videos add column audience text not null default 'all'
  check (audience in ('all', 'group', 'employees'));
update public.training_videos set audience = 'group' where target_lines <> '{}' or target_sections <> '{}';
alter table public.training_videos add constraint training_videos_group_has_target
  check (audience <> 'group' or target_lines <> '{}' or target_sections <> '{}');

create table public.training_video_employees (
  video_id uuid not null references public.training_videos(id) on delete cascade,
  employee_id text not null references public.employees(id),
  primary key (video_id, employee_id)
);
create index training_video_employees_employee_idx on public.training_video_employees (employee_id);
alter table public.training_video_employees enable row level security;
revoke all on public.training_video_employees from anon, authenticated;

-- กติกาเดียวว่าใครต้องดูอะไร ทุกหน้าจอใช้ฟังก์ชันนี้
create function public.training_targets(p_employee_id text default null)
returns table (video_id uuid, employee_id text)
language sql stable security definer set search_path to '' as $$
  select v.id, e.id from public.training_videos v
  join public.employees e on case v.audience
    when 'all' then true
    when 'group' then (v.target_lines = '{}' or e.line = any (v.target_lines))
                  and (v.target_sections = '{}' or e.section = any (v.target_sections))
    else exists (select 1 from public.training_video_employees x where x.video_id = v.id and x.employee_id = e.id) end
  where v.active and (p_employee_id is null or e.id = p_employee_id)
$$;

create or replace function public.training_required(p_employee_id text)
returns table (video_id uuid, passed_at timestamptz)
language sql stable security definer set search_path to '' as $$
  select g.video_id, (select max(s.finished_at) from public.training_sessions s
                       where s.video_id = g.video_id and s.employee_id = g.employee_id and s.status = 'passed')
  from public.training_targets(p_employee_id) g
$$;

create or replace function public.training_admin_overview() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(true);
  return jsonb_build_object(
    'videos', (select coalesce(jsonb_agg(to_jsonb(v) || jsonb_build_object('employee_ids',
        (select coalesce(jsonb_agg(x.employee_id order by x.employee_id), '[]')
           from public.training_video_employees x where x.video_id = v.id)) order by v.created_at desc), '[]')
      from public.training_videos v),
    'lines', (select coalesce(jsonb_agg(x order by x), '[]') from
      (select distinct line x from public.employees where active and trim(coalesce(line, '')) <> '') t),
    'sections', (select coalesce(jsonb_agg(x order by x), '[]') from
      (select distinct section x from public.employees where active and trim(coalesce(section, '')) <> '') t));
end $$;

-- ตรวจรหัสก่อนบันทึก: คืนเฉพาะรหัสที่มีอยู่จริง
create function public.training_lookup(p_ids text[]) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(true);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'line', e.line,
      'active', e.active, 'has_face', exists (select 1 from public.face_profiles f where f.employee_id = e.id)) order by e.id), '[]')
    from public.employees e where e.id = any (p_ids));
end $$;

drop function public.training_save_video(uuid, text, text, text, numeric, numeric, text[], text[], boolean);
create function public.training_save_video(
  p_id uuid, p_title text, p_description text, p_storage_path text, p_duration_sec numeric,
  p_max_away_pct numeric, p_audience text, p_target_lines text[], p_target_sections text[],
  p_employee_ids text[], p_active boolean) returns uuid
language plpgsql security definer set search_path to '' as $$
declare vid uuid; ids text[]; unknown text;
  l text[] := case when p_audience = 'group' then coalesce(p_target_lines, '{}') else '{}' end;
  s text[] := case when p_audience = 'group' then coalesce(p_target_sections, '{}') else '{}' end;
begin
  perform public.training_require(true);
  if p_audience = 'group' and l = '{}' and s = '{}' then
    raise exception 'เลือกไลน์หรือ section อย่างน้อยหนึ่งรายการ';
  end if;
  ids := case when p_audience = 'employees' then
    array(select distinct trim(x) from unnest(p_employee_ids) x where trim(coalesce(x, '')) <> '') else '{}' end;
  if p_audience = 'employees' and ids = '{}' then
    raise exception 'ใส่รหัสพนักงานอย่างน้อยหนึ่งคน';
  end if;
  select string_agg(x, ', ') into unknown from unnest(ids) x
    where not exists (select 1 from public.employees e where e.id = x);
  if unknown is not null then raise exception 'ไม่พบรหัสพนักงาน: %', unknown; end if;

  if p_id is null then
    insert into public.training_videos (title, description, storage_path, duration_sec, max_away_pct,
      audience, target_lines, target_sections, active, created_by)
    values (trim(p_title), coalesce(p_description, ''), p_storage_path, p_duration_sec, p_max_away_pct,
      p_audience, l, s, p_active, auth.uid())
    returning id into vid;
  else
    -- เปลี่ยนไฟล์วิดีโอของรายการเดิมไม่ได้ เพื่อให้ประวัติตรงกับคลิปที่ดูจริง
    update public.training_videos set title = trim(p_title), description = coalesce(p_description, ''),
      max_away_pct = p_max_away_pct, audience = p_audience, target_lines = l, target_sections = s, active = p_active
    where id = p_id returning id into vid;
    if vid is null then raise exception 'ไม่พบวิดีโอนี้'; end if;
    delete from public.training_video_employees where video_id = vid and employee_id <> all (ids);
  end if;
  insert into public.training_video_employees (video_id, employee_id)
    select vid, x from unnest(ids) x on conflict do nothing;
  return vid;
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
      coalesce(jsonb_agg(v.title order by v.created_at) filter (where g.video_id is not null and p.video_id is null), '[]') as missing
    from public.employees e
    left join public.training_targets() g on g.employee_id = e.id
    left join public.training_videos v on v.id = g.video_id
    left join (select distinct video_id, employee_id from public.training_sessions where status = 'passed') p
      on p.video_id = g.video_id and p.employee_id = e.id
    where e.active group by e.id) t);
end $$;

revoke all on function public.training_targets(text) from public, anon, authenticated;
revoke all on function public.training_lookup(text[]) from public, anon, authenticated;
revoke all on function public.training_save_video(uuid, text, text, text, numeric, numeric, text, text[], text[], text[], boolean) from public, anon, authenticated;
grant execute on function public.training_lookup(text[]) to authenticated;
grant execute on function public.training_save_video(uuid, text, text, text, numeric, numeric, text, text[], text[], text[], boolean) to authenticated;
