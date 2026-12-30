-- Journal accounts: each signed-in user owns trips, media rows, and storage files.

create table public.journal_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  journal_name text not null default 'My travel journal' check (char_length(journal_name) between 1 and 80),
  share_token text unique check (share_token is null or share_token ~ '^[a-f0-9]{32}$'),
  share_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint journal_profiles_share_token_required check (not share_enabled or share_token is not null)
);

create table public.journal_trips (
  id text primary key check (id ~ '^[a-z0-9]{8,40}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  place text not null default '' check (char_length(place) <= 150),
  trip_date date,
  notes text not null default '' check (char_length(notes) <= 5000),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  created_at bigint not null,
  updated_at timestamptz not null default now()
);

create index journal_trips_user_id_idx on public.journal_trips (user_id);

create table public.journal_media (
  id text primary key check (id ~ '^[a-z0-9]{8,40}$'),
  trip_id text not null references public.journal_trips (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('photo', 'video', 'youtube')),
  name text not null default '' check (char_length(name) <= 200),
  youtube_id text check (youtube_id is null or youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  storage_path text,
  content_type text,
  byte_size bigint not null default 0 check (byte_size >= 0 and byte_size <= 104857600),
  sort_order integer not null default 0,
  constraint journal_media_payload check (
    (kind = 'youtube' and youtube_id is not null and storage_path is null)
    or (kind in ('photo', 'video') and storage_path is not null and youtube_id is null)
  )
);

create index journal_media_trip_id_idx on public.journal_media (trip_id);
create index journal_media_user_id_idx on public.journal_media (user_id);

create or replace function public.enforce_journal_quota()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  used bigint;
begin
  select coalesce(sum(byte_size), 0) into used
  from public.journal_media
  where user_id = new.user_id;
  if used > 524288000 then
    raise exception 'Journal storage limit reached';
  end if;
  return new;
end;
$$;

create trigger journal_media_quota
after insert or update of byte_size on public.journal_media
for each row execute function public.enforce_journal_quota();

create or replace function public.handle_new_journal_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.journal_profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_journal_user() from public, anon, authenticated;

create trigger on_auth_user_created_journal
after insert on auth.users
for each row execute function public.handle_new_journal_user();

alter table public.journal_profiles enable row level security;
alter table public.journal_trips enable row level security;
alter table public.journal_media enable row level security;

grant select, insert, update, delete on public.journal_profiles to authenticated;
grant select, insert, update, delete on public.journal_trips to authenticated;
grant select, insert, update, delete on public.journal_media to authenticated;

create policy journal_profiles_own on public.journal_profiles
  for all to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy journal_trips_own on public.journal_trips
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy journal_media_own on public.journal_media
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.journal_trips t
      where t.id = trip_id and t.user_id = (select auth.uid())
    )
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('journal-media', 'journal-media', false, 104857600, null)
on conflict (id) do nothing;

create policy journal_media_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'journal-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy journal_media_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'journal-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy journal_media_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'journal-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'journal-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy journal_media_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'journal-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.shared_journal(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  result jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{32}$' then
    return null;
  end if;
  select id into owner
  from public.journal_profiles
  where share_enabled and share_token = p_token;
  if owner is null then
    return null;
  end if;
  select jsonb_build_object(
    'name', p.journal_name,
    'trips', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'title', t.title,
        'place', t.place,
        'date', coalesce(to_char(t.trip_date, 'YYYY-MM-DD'), ''),
        'notes', t.notes,
        'lat', t.lat,
        'lng', t.lng,
        'createdAt', t.created_at,
        'media', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', m.id,
            'kind', m.kind,
            'name', m.name,
            'youtubeId', m.youtube_id,
            'path', m.storage_path,
            'contentType', m.content_type
          ) order by m.sort_order, m.id)
          from public.journal_media m
          where m.trip_id = t.id
        ), '[]'::jsonb)
      ) order by t.trip_date desc nulls last, t.created_at desc)
      from public.journal_trips t
      where t.user_id = owner
    ), '[]'::jsonb)
  ) into result
  from public.journal_profiles p
  where p.id = owner;
  return result;
end;
$$;

revoke all on function private.shared_journal(text) from public, anon, authenticated;

create or replace function public.get_shared_journal(p_token text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.shared_journal(p_token);
$$;

revoke all on function public.get_shared_journal(text) from public;
grant execute on function public.get_shared_journal(text) to anon, authenticated;
grant usage on schema private to anon, authenticated;
grant execute on function private.shared_journal(text) to anon, authenticated;
