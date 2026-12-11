-- Supabase Log Studio — Hosted Demo Project Schema
-- Exercises: Postgres Database + RLS, Auth, Storage, Realtime, and Dreambase Launch Checklist RPC.

create extension if not exists pgcrypto;

-- 1. Markdown Incident Reports (published directly from Mardo or Web Hub)
create table if not exists public.incident_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  author_id uuid references auth.users(id) on delete set null,
  author_label text not null default 'Mardo Investigator',
  title text not null,
  severity text not null default 'P1' check (severity in ('P1', 'P2', 'P3', 'INFO')),
  summary text not null default '',
  source_file text not null default 'supabase-logs-50g.ndjson',
  source_bytes bigint not null default 0,
  search_metrics text not null default '',
  markdown_body text not null,
  storage_md_path text,
  storage_ndjson_path text,
  evidence_count integer not null default 0,
  checklist_score integer not null default 100
);

create index if not exists idx_incident_reports_created_at
  on public.incident_reports (created_at desc);

alter table public.incident_reports enable row level security;

drop policy if exists "Anyone can view incident reports" on public.incident_reports;
create policy "Anyone can view incident reports"
  on public.incident_reports for select
  using (true);

drop policy if exists "Authenticated users can publish incident reports" on public.incident_reports;
create policy "Authenticated users can publish incident reports"
  on public.incident_reports for insert
  to authenticated
  with check (auth.uid() is not null and (author_id is null or author_id = auth.uid()));

drop policy if exists "Authors can update own incident reports" on public.incident_reports;
create policy "Authors can update own incident reports"
  on public.incident_reports for update
  to authenticated
  using (author_id = auth.uid())
  with check (author_id = auth.uid());

-- 2. Pinned Evidence Lines (exact byte offsets into local multi-GiB NDJSON files)
create table if not exists public.incident_evidence (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.incident_reports(id) on delete cascade,
  created_at timestamptz not null default now(),
  event_time text not null default '',
  service text not null default 'Postgres',
  level text not null default 'ERROR',
  byte_offset bigint not null default 0,
  message text not null default '',
  note text not null default '',
  raw_payload jsonb
);

create index if not exists idx_incident_evidence_report_id
  on public.incident_evidence (report_id, byte_offset);

alter table public.incident_evidence enable row level security;

drop policy if exists "Anyone can view incident evidence" on public.incident_evidence;
create policy "Anyone can view incident evidence"
  on public.incident_evidence for select
  using (true);

drop policy if exists "Authenticated users can add evidence" on public.incident_evidence;
create policy "Authenticated users can add evidence"
  on public.incident_evidence for insert
  to authenticated
  with check (auth.uid() is not null);

-- 3. Dreambase 17-Point Launch Checklist Runs
create table if not exists public.launch_checklist_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  triggered_by uuid references auth.users(id) on delete set null,
  source text not null default 'mardo-plugin',
  pass_count integer not null default 0,
  warn_count integer not null default 0,
  fail_count integer not null default 0,
  findings jsonb not null default '[]'::jsonb
);

create index if not exists idx_launch_checklist_runs_created_at
  on public.launch_checklist_runs (created_at desc);

alter table public.launch_checklist_runs enable row level security;

drop policy if exists "Anyone can view checklist runs" on public.launch_checklist_runs;
create policy "Anyone can view checklist runs"
  on public.launch_checklist_runs for select
  using (true);

drop policy if exists "Authenticated users can insert checklist runs" on public.launch_checklist_runs;
create policy "Authenticated users can insert checklist runs"
  on public.launch_checklist_runs for insert
  to authenticated
  with check (auth.uid() is not null);

-- 4. Demo Workload Tables (generate real Postgres / API / Realtime logs during traffic bursts)
create table if not exists public.demo_orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  org_id text not null,
  trace_id text not null,
  status text not null default 'pending',
  amount_cents integer not null default 0,
  region text not null default 'us-east-1'
);

create index if not exists idx_demo_orders_org_trace
  on public.demo_orders (org_id, trace_id);

alter table public.demo_orders enable row level security;

drop policy if exists "Anyone can view demo orders" on public.demo_orders;
create policy "Anyone can view demo orders"
  on public.demo_orders for select
  using (true);

drop policy if exists "Authenticated users can insert demo orders" on public.demo_orders;
create policy "Authenticated users can insert demo orders"
  on public.demo_orders for insert
  to authenticated
  with check (auth.uid() is not null and org_id <> 'org_99148203_denied');

create table if not exists public.demo_telemetry (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  trace_id text not null,
  service text not null,
  level text not null,
  message text not null,
  latency_ms integer not null default 0,
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists idx_demo_telemetry_created_at
  on public.demo_telemetry (created_at desc);

alter table public.demo_telemetry enable row level security;

drop policy if exists "Anyone can view demo telemetry" on public.demo_telemetry;
create policy "Anyone can view demo telemetry"
  on public.demo_telemetry for select
  using (true);

drop policy if exists "Authenticated users can insert demo telemetry" on public.demo_telemetry;
create policy "Authenticated users can insert demo telemetry"
  on public.demo_telemetry for insert
  to authenticated
  with check (auth.uid() is not null);

-- 5. Safe Dreambase Launch Checklist Live DB Diagnostics RPC
create or replace function public.get_launch_checklist_diagnostics()
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_total_tables integer := 0;
  v_no_rls text[] := '{}';
  v_seq_heavy text[] := '{}';
  v_definer_funcs text[] := '{}';
  v_ext_count integer := 0;
  v_pg_version text := current_setting('server_version');
begin
  select count(*)
    into v_total_tables
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r';

  select coalesce(array_agg(c.relname order by c.relname), '{}')
    into v_no_rls
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;

  select coalesce(array_agg(relname order by seq_scan desc), '{}')
    into v_seq_heavy
    from pg_catalog.pg_stat_user_tables
   where schemaname = 'public' and seq_scan > 100 and idx_scan = 0;

  select coalesce(array_agg(p.proname order by p.proname), '{}')
    into v_definer_funcs
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef = true;

  select count(*) into v_ext_count from pg_catalog.pg_extension;

  return jsonb_build_object(
    'checked_at', now(),
    'postgres_version', v_pg_version,
    'total_public_tables', v_total_tables,
    'tables_without_rls', v_no_rls,
    'seq_scan_heavy_tables', v_seq_heavy,
    'security_definer_functions', v_definer_funcs,
    'extension_count', v_ext_count
  );
end;
$$;

grant execute on function public.get_launch_checklist_diagnostics() to anon, authenticated;

-- 6. Storage Bucket for Exported Markdown Reports & Evidence NDJSON Slices
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'incident-artifacts',
  'incident-artifacts',
  true,
  10485760,
  array['text/markdown', 'text/plain', 'application/x-ndjson', 'application/json']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read incident artifacts" on storage.objects;
create policy "Public read incident artifacts"
  on storage.objects for select
  using (bucket_id = 'incident-artifacts');

drop policy if exists "Authenticated upload incident artifacts" on storage.objects;
create policy "Authenticated upload incident artifacts"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'incident-artifacts');

drop policy if exists "Authenticated update incident artifacts" on storage.objects;
create policy "Authenticated update incident artifacts"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'incident-artifacts');

-- 7. Realtime Publication for Live Incident Feed & Telemetry Alerts
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'incident_reports'
  ) then
    alter publication supabase_realtime add table public.incident_reports;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'demo_telemetry'
  ) then
    alter publication supabase_realtime add table public.demo_telemetry;
  end if;
end $$;
