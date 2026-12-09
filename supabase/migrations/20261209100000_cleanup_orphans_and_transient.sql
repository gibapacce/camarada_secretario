-- Limpeza diária em lotes de fotos órfãs e dados transitórios vencidos.
-- Retenção padrão:
--   - assistant_state / telegram_link_codes: assim que expires_at < p_now
--   - processed_messages: 30 dias após received_at
--   - task_photos removidas logicamente: 7 dias após deleted_at
--   - objetos órfãos no bucket storage.objects (quando existir): 24 h de carência após created_at

alter table public.task_photos
  add column storage_cleaned_at timestamptz;

create index task_photos_deleted_uncleaned_idx
  on public.task_photos (deleted_at)
  where deleted_at is not null and storage_cleaned_at is null;

create index processed_messages_received_idx
  on public.processed_messages (received_at);

create function public.cleanup_transient_data(
  p_now timestamptz default now(),
  p_retention_days integer default 30,
  p_limit integer default 200,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_retention_days integer := least(greatest(coalesce(p_retention_days, 30), 1), 3650);
  v_limit integer := least(greatest(coalesce(p_limit, 200), 1), 1000);
  v_dry_run boolean := coalesce(p_dry_run, false);
  v_cutoff timestamptz := v_now - make_interval(days => v_retention_days);
  v_assistant_state integer := 0;
  v_telegram_codes integer := 0;
  v_processed_messages integer := 0;
begin
  if v_dry_run then
    select count(*)::int into v_assistant_state
    from (
      select 1 from assistant_state
      where expires_at < v_now
      order by expires_at asc
      limit v_limit
    ) s;

    select count(*)::int into v_telegram_codes
    from (
      select 1 from telegram_link_codes
      where expires_at < v_now
      order by expires_at asc
      limit v_limit
    ) c;

    select count(*)::int into v_processed_messages
    from (
      select 1 from processed_messages
      where received_at < v_cutoff
      order by received_at asc
      limit v_limit
    ) m;
  else
    delete from assistant_state
    where member_id in (
      select member_id from assistant_state
      where expires_at < v_now
      order by expires_at asc
      limit v_limit
    );
    get diagnostics v_assistant_state = row_count;

    delete from telegram_link_codes
    where code_hash in (
      select code_hash from telegram_link_codes
      where expires_at < v_now
      order by expires_at asc
      limit v_limit
    );
    get diagnostics v_telegram_codes = row_count;

    delete from processed_messages
    where (provider, provider_message_id) in (
      select provider, provider_message_id from processed_messages
      where received_at < v_cutoff
      order by received_at asc
      limit v_limit
    );
    get diagnostics v_processed_messages = row_count;
  end if;

  return jsonb_build_object(
    'assistant_state', v_assistant_state,
    'telegram_link_codes', v_telegram_codes,
    'processed_messages', v_processed_messages,
    'dry_run', v_dry_run
  );
end;
$$;

create function public.list_orphan_photos(
  p_now timestamptz default now(),
  p_retention_days integer default 7,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_retention_days integer := least(greatest(coalesce(p_retention_days, 7), 0), 3650);
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_cutoff timestamptz := v_now - make_interval(days => v_retention_days);
  v_soft jsonb := '[]'::jsonb;
  v_paths text[] := array[]::text[];
  v_remaining integer;
  v_storage jsonb := '[]'::jsonb;
begin
  select
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'photo_id', p.id,
          'storage_path', p.storage_path,
          'reason', 'soft_deleted'
        )
        order by p.deleted_at asc, p.id asc
      ),
      '[]'::jsonb
    ),
    coalesce(array_agg(p.storage_path), array[]::text[])
  into v_soft, v_paths
  from (
    select id, storage_path, deleted_at
    from task_photos
    where deleted_at is not null
      and storage_cleaned_at is null
      and deleted_at < v_cutoff
    order by deleted_at asc, id asc
    limit v_limit
  ) p;

  v_remaining := v_limit - jsonb_array_length(v_soft);

  if v_remaining > 0 and to_regclass('storage.objects') is not null then
    execute $q$
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'photo_id', null,
            'storage_path', o.name,
            'reason', 'storage_orphan'
          )
          order by o.created_at asc, o.name asc
        ),
        '[]'::jsonb
      )
      from (
        select name, created_at
        from storage.objects
        where bucket_id = 'task-photos'
          and created_at < $1
          and not exists (
            select 1 from public.task_photos tp
            where tp.storage_path = storage.objects.name
              and tp.deleted_at is null
          )
          and not (name = any($2))
        order by created_at asc, name asc
        limit $3
      ) o
    $q$
    into v_storage
    using v_now - interval '24 hours', v_paths, v_remaining;
  end if;

  return v_soft || v_storage;
end;
$$;

create function public.mark_photos_cleaned(
  p_photo_ids jsonb,
  p_now timestamptz default now()
)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_count integer := 0;
begin
  if p_photo_ids is null or jsonb_typeof(p_photo_ids) <> 'array'
    or jsonb_array_length(p_photo_ids) = 0 then
    return 0;
  end if;
  update task_photos
  set storage_cleaned_at = coalesce(p_now, now())
  where id in (select (jsonb_array_elements_text(p_photo_ids))::uuid)
    and deleted_at is not null
    and storage_cleaned_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.cleanup_transient_data(timestamptz, integer, integer, boolean)
  from public;
revoke execute on function public.list_orphan_photos(timestamptz, integer, integer) from public;
revoke execute on function public.mark_photos_cleaned(jsonb, timestamptz) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function
      public.cleanup_transient_data(timestamptz, integer, integer, boolean)
      from anon, authenticated;
    revoke execute on function public.list_orphan_photos(timestamptz, integer, integer)
      from anon, authenticated;
    revoke execute on function public.mark_photos_cleaned(jsonb, timestamptz)
      from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function
      public.cleanup_transient_data(timestamptz, integer, integer, boolean)
      to service_role;
    grant execute on function public.list_orphan_photos(timestamptz, integer, integer)
      to service_role;
    grant execute on function public.mark_photos_cleaned(jsonb, timestamptz)
      to service_role;
  end if;
end;
$$;
