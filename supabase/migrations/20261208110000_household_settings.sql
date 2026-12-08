-- Ajustes da casa pela interface (horário de silêncio e lembrete diário de atrasadas).
-- quiet_start = quiet_end desliga o horário de silêncio (lembretes saem a qualquer hora).

create function public.update_household_settings(
  p_household_id uuid,
  p_actor_member_id uuid,
  p_quiet_start time default null,
  p_quiet_end time default null,
  p_overdue_reminder_time time default null,
  p_overdue_reminder_days smallint default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_household households;
begin
  perform _assert_member(p_household_id, p_actor_member_id, 'forbidden');

  if (p_quiet_start is null) <> (p_quiet_end is null) then
    perform _fail('invalid_input', 'quiet_hours');
  end if;
  if p_quiet_start is null and p_overdue_reminder_time is null and p_overdue_reminder_days is null then
    perform _fail('invalid_input', 'empty_settings');
  end if;
  if p_overdue_reminder_days is not null and (p_overdue_reminder_days < 0 or p_overdue_reminder_days > 365) then
    perform _fail('invalid_input', 'overdue_reminder_days');
  end if;

  update households set
    quiet_start = coalesce(p_quiet_start, quiet_start),
    quiet_end = coalesce(p_quiet_end, quiet_end),
    overdue_reminder_time = coalesce(p_overdue_reminder_time, overdue_reminder_time),
    overdue_reminder_days = coalesce(p_overdue_reminder_days, overdue_reminder_days)
  where id = p_household_id
  returning * into v_household;

  if not found then
    perform _fail('invalid_input', 'household');
  end if;

  return jsonb_build_object(
    'ok', true,
    'household', jsonb_build_object(
      'id', v_household.id,
      'name', v_household.name,
      'timezone', v_household.timezone,
      'quiet_start', to_char(v_household.quiet_start, 'HH24:MI'),
      'quiet_end', to_char(v_household.quiet_end, 'HH24:MI'),
      'overdue_reminder_time', to_char(v_household.overdue_reminder_time, 'HH24:MI'),
      'overdue_reminder_days', v_household.overdue_reminder_days
    )
  );
end;
$$;

revoke execute on function public.update_household_settings(uuid, uuid, time, time, time, smallint) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.update_household_settings(uuid, uuid, time, time, time, smallint)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.update_household_settings(uuid, uuid, time, time, time, smallint)
      to service_role;
  end if;
end;
$$;
