-- eCOA migration packages: many GlobalLink .txlf files handled together, with
-- the paper reference documents and XCompare reports they are checked against.
-- Additive only. Written by the server (service role); RLS on, no policies.

create table if not exists public.migration_packages (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  reference         text not null unique,
  external_ref      text unique,
  client_id         uuid references public.clients(id) on delete set null,
  project_id        uuid references public.projects(id) on delete set null,
  source_lang       text not null references public.languages(code),
  target_lang       text not null references public.languages(code),
  instructions      text not null default '',
  assigned_to       uuid references public.profiles(id) on delete set null,
  deadline          timestamptz,
  third_party_ai_allowed boolean not null default false,
  status            text not null default 'draft'
                    check (status in ('draft','compared','in_review','done','cancelled')),
  compared_at       timestamptz,
  submission_id     text unique,
  meta              jsonb not null default '{}'::jsonb,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists migration_packages_created_idx on public.migration_packages (created_at desc);
alter table public.migration_packages enable row level security;

alter table public.jobs add column if not exists package_id uuid references public.migration_packages(id) on delete set null;
create index if not exists jobs_package_idx on public.jobs (package_id) where package_id is not null;

create table if not exists public.migration_references (
  id            uuid primary key default gen_random_uuid(),
  package_id    uuid not null references public.migration_packages(id) on delete cascade,
  kind          text not null check (kind in ('paper_source','paper_target','xcompare_report','instructions')),
  filename      text not null,
  storage_path  text not null,
  -- paper documents: [{"t": text with {b}{i}{u} marks}]; reports: their rows
  content       jsonb not null default '[]'::jsonb,
  -- the one file a report (or paper document) belongs to; null = whole package
  job_id        uuid references public.jobs(id) on delete set null,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists migration_references_package_idx on public.migration_references (package_id);
alter table public.migration_references enable row level security;

create table if not exists public.segment_migration (
  segment_id      uuid primary key references public.segments(id) on delete cascade,
  job_id          uuid not null references public.jobs(id) on delete cascade,
  package_id      uuid not null references public.migration_packages(id) on delete cascade,
  -- what the file arrived with, before anyone changed it
  prefill_text    text not null default '',
  similarity      numeric,          -- paper vs electronic source, 0-100; null = not compared
  paper_source    text not null default '',
  tracked_changes text not null default '',
  reference_text  text not null default '',
  case_no         smallint check (case_no in (1,2,3)),
  action          text not null check (action in ('keep','review','edit')),
  flags           text[] not null default '{}',
  note            text not null default '',
  consistency     text not null default '',
  drafted_at      timestamptz,
  draft_text      text,
  updated_at      timestamptz not null default now()
);
create index if not exists segment_migration_job_idx on public.segment_migration (job_id);
create index if not exists segment_migration_package_idx on public.segment_migration (package_id, action);
alter table public.segment_migration enable row level security;

-- Text prepared for the linguist to review (unconfirmed until they confirm).
alter table public.segments drop constraint if exists segments_target_origin_chk;
alter table public.segments add constraint segments_target_origin_chk check (
  target_origin is null or target_origin = any (array[
    'human','mt','mt_edited','tm','tm_edited','copied_source','prepared','prepared_edited'
  ]));

alter table public.segment_edits drop constraint if exists segment_edits_action_check;
alter table public.segment_edits add constraint segment_edits_action_check check (action in
  ('save','confirm','clear','exclude','include','correct_source','illegible','qa_edit','prepare','import'));

-- Excel files (XCompare reports, spreadsheet jobs) and GlobalLink files.
update storage.buckets
set allowed_mime_types = (
  select array_agg(distinct m) from unnest(allowed_mime_types || array[
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ]) m)
where id = 'cat-source-files' and allowed_mime_types is not null;
