-- Sem horário de silêncio: lembretes saem a qualquer hora (início = fim desliga o silêncio).
-- Para voltar: update households set quiet_start = '21:00', quiet_end = '09:00';
-- Novas casas continuam com o padrão 21:00–09:00.

update public.households set quiet_start = '00:00', quiet_end = '00:00';

-- Sem silêncio, o aviso "no prazo" de uma tarefa só com data (prazo 23:59) sairia às 23:59.
-- Ele continua indo para a manhã do mesmo dia (09:00), como acontecia com o silêncio padrão.
create or replace function public._quiet_earlier(p_ts timestamptz, p_tz text, p_start time, p_end time)
returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_local timestamp := p_ts at time zone p_tz;
begin
  if p_start = p_end then
    if v_local::time = time '23:59' then
      return (v_local::date + time '09:00') at time zone p_tz;
    end if;
    return p_ts;
  end if;
  if not _in_quiet(v_local::time, _quiet_margin_start(p_start), p_end) then
    return p_ts;
  end if;
  if v_local::time >= p_end then
    return (v_local::date + p_end) at time zone p_tz;
  end if;
  return (v_local::date - 1 + p_end) at time zone p_tz;
end;
$$;
