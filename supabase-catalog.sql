-- Destroyer's Domain: Master Catalog online. Paste into Supabase SQL Editor, run once.
-- Public read (anyone can browse the catalog), write only for developer accounts
-- (profiles.is_developer = true, set via supabase-dev-role.sql).
-- Catalog artwork lives in the existing public 'artwork' bucket under
-- catalog/<catalog-id>-cover.webp etc. (run supabase-artwork.sql first).

create table if not exists public.catalog_entries (
  id text primary key,
  collection text not null,
  title text not null,
  data jsonb not null default '{}'::jsonb,
  artwork_url text,
  status text not null default 'published' check (status in ('published', 'unpublished')),
  updated_at timestamptz not null default now()
);

create index if not exists catalog_entries_collection_idx
  on public.catalog_entries (collection);
create index if not exists catalog_entries_title_idx
  on public.catalog_entries (lower(title));

create or replace function public.touch_catalog_entry()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists touch_catalog_entry on public.catalog_entries;
create trigger touch_catalog_entry before update on public.catalog_entries
  for each row execute function public.touch_catalog_entry();

alter table public.catalog_entries enable row level security;

drop policy if exists "catalog public read" on public.catalog_entries;
create policy "catalog public read" on public.catalog_entries
  for select using (true);

drop policy if exists "catalog developer insert" on public.catalog_entries;
create policy "catalog developer insert" on public.catalog_entries
  for insert to authenticated
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_developer
  ));

drop policy if exists "catalog developer update" on public.catalog_entries;
create policy "catalog developer update" on public.catalog_entries
  for update to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_developer
  ))
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_developer
  ));

drop policy if exists "catalog developer delete" on public.catalog_entries;
create policy "catalog developer delete" on public.catalog_entries
  for delete to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_developer
  ));

-- Catalog artwork: developer-only write inside the catalog/ folder of the
-- artwork bucket. Public read already comes from supabase-artwork.sql.
drop policy if exists "catalog artwork developer insert" on storage.objects;
create policy "catalog artwork developer insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'artwork'
    and (storage.foldername(name))[1] = 'catalog'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_developer
    )
  );

drop policy if exists "catalog artwork developer update" on storage.objects;
create policy "catalog artwork developer update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'artwork'
    and (storage.foldername(name))[1] = 'catalog'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_developer
    )
  )
  with check (
    bucket_id = 'artwork'
    and (storage.foldername(name))[1] = 'catalog'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_developer
    )
  );

drop policy if exists "catalog artwork developer delete" on storage.objects;
create policy "catalog artwork developer delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'artwork'
    and (storage.foldername(name))[1] = 'catalog'
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.is_developer
    )
  );
