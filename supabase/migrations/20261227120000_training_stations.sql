-- จุดตรวจแยกตาม process: หนึ่งคลิป = หนึ่ง process ที่เครื่องเลือกตรวจได้
create function public.training_stations() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  perform public.training_require(false);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title) order by title), '[]')
    from public.training_videos where active);
end $$;

-- เพิ่ม valid_until รายคลิป เพื่อบอกเวลาหมดสิทธิ์ของ process ที่ตรวจ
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
      'duration_sec', v.duration_sec, 'max_away_pct', v.max_away_pct, 'passed_at', r.passed_at,
      'valid_until', public.training_valid_until(r.passed_at))
      order by (r.passed_at is not null), v.created_at), '[]')
    into vids
    from public.training_required(e.id) r join public.training_videos v on v.id = r.video_id;
  return jsonb_build_object('found', true, 'employee_id', e.id, 'name', e.name, 'line', e.line,
    'section', e.section, 'distance', m.distance, 'videos', vids,
    'can_enter', not exists (select 1 from public.training_required(e.id) r where r.passed_at is null),
    'valid_until', public.training_access_until(e.id));
end $$;

revoke all on function public.training_stations() from public, anon, authenticated;
grant execute on function public.training_stations() to authenticated;
