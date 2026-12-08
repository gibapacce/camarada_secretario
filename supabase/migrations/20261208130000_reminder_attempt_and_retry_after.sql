-- Garante que uma tentativa expirada de finish_reminder não sobrescreva uma reserva mais recente
-- (comparando p_attempt com attempt_count) e respeita retry_after (429) do Telegram no próximo envio.

drop function public.finish_reminder(uuid, text, text, timestamptz);

create function public.finish_reminder(
  p_id uuid,
  p_outcome text,
  p_error text default null,
  p_now timestamptz default now(),
  p_attempt smallint default null,
  p_retry_after_seconds integer default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_max_attempts constant integer := 5;
  v_max_retry_after constant integer := 86400;
  v_retry_after integer;
  v_row reminder_deliveries;
begin
  if p_outcome is null or p_outcome not in ('sent', 'retry', 'failed') then
    perform _fail('invalid_input');
  end if;
  if p_attempt is not null and p_attempt < 1 then
    perform _fail('invalid_input');
  end if;
  if p_retry_after_seconds is not null and p_retry_after_seconds < 0 then
    perform _fail('invalid_input');
  end if;

  v_retry_after := case
    when p_retry_after_seconds is not null and p_retry_after_seconds > 0
      then least(p_retry_after_seconds, v_max_retry_after)
    else null
  end;

  update reminder_deliveries d set
    status = case
      when p_outcome = 'sent' then 'sent'
      when p_outcome = 'retry' and d.attempt_count < v_max_attempts then 'pending'
      else 'failed'
    end,
    sent_at = case when p_outcome = 'sent' then p_now end,
    last_error = case when p_outcome = 'sent' then null else left(p_error, 100) end,
    next_attempt_at = case
      when p_outcome = 'retry' then p_now + greatest(
        make_interval(mins => power(2, d.attempt_count)::int),
        coalesce(make_interval(secs => v_retry_after), interval '0 seconds')
      )
      else d.next_attempt_at
    end
  where d.id = p_id
    and d.status = 'sending'
    and (p_attempt is null or d.attempt_count = p_attempt)
  returning * into v_row;

  if not found then
    return '{"ok": false, "error": "not_claimed"}'::jsonb;
  end if;
  return jsonb_build_object(
    'ok', true,
    'status', v_row.status,
    'next_attempt_at', v_row.next_attempt_at
  );
end;
$$;

revoke execute on function public.finish_reminder(uuid, text, text, timestamptz, smallint, integer) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.finish_reminder(uuid, text, text, timestamptz, smallint, integer)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.finish_reminder(uuid, text, text, timestamptz, smallint, integer)
      to service_role;
  end if;
end;
$$;
