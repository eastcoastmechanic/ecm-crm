-- Employee Day: the office builds one employee's day, reviews the text, and sends it.
--
--   staff.phone            : mobile the day text goes to
--   staff.teams_upn        : Microsoft sign-in (email or UPN) for a Teams chat
--   staff.day_delivery     : sms, teams, or both. Nothing sends until the office presses Send.
--   staff.active           : inactive people drop off the day picker. Existing rows stay active.
--   employee_day_templates : the procedures and the questions, edited on Employee Day → Procedures.
--                            The first office visit writes the starter set (mini-split, boiler flush,
--                            Altherma, PM, install, service call). Edit those rows; they are not
--                            overwritten.
--   employee_day_packets   : one draft per employee per New York date. The token is the mobile
--                            checklist link. There is no employee login on that page.
--   employee_day_items     : the questions for that day, and the answers the employee saves.
--
-- Prices are never stored here. Additive. Safe to re-run. No data is deleted.
-- 0089 is the Daily Rundown Quo send (a separate change). This file is 0090.

alter table staff add column if not exists phone text;
alter table staff add column if not exists teams_upn text;
alter table staff add column if not exists day_delivery text not null default 'sms';
alter table staff add column if not exists active boolean not null default true;

alter table staff drop constraint if exists staff_day_delivery_check;
alter table staff add constraint staff_day_delivery_check check (day_delivery in ('sms', 'teams', 'both'));

create table if not exists employee_day_templates (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  job_types text[] not null default '{}',
  keywords text[] not null default '{}',
  position integer not null default 0,
  steps jsonb not null,
  items jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists employee_day_packets (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff(id) on delete cascade,
  work_date date not null,
  token uuid not null default gen_random_uuid() unique,
  message text not null,
  stops jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'sent')),
  sent_at timestamptz,
  sent_sms_at timestamptz,
  sent_teams_at timestamptz,
  quo_message_id text,
  teams_via text,
  send_error text,
  send_claimed_at timestamptz,
  created_by uuid references staff(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (staff_id, work_date)
);

create table if not exists employee_day_items (
  id uuid primary key default gen_random_uuid(),
  packet_id uuid not null references employee_day_packets(id) on delete cascade,
  job_id uuid references jobs(id) on delete set null,
  stop_position integer not null,
  item_position integer not null,
  label text not null,
  kind text not null check (kind in ('check', 'text', 'number', 'photo', 'signoff')),
  prompt text not null,
  required boolean not null default true,
  answer text,
  done_at timestamptz,
  unique (packet_id, stop_position, item_position)
);

create index if not exists employee_day_items_packet_idx on employee_day_items (packet_id);
create index if not exists employee_day_packets_token_idx on employee_day_packets (token);

alter table employee_day_templates enable row level security;
alter table employee_day_packets enable row level security;
alter table employee_day_items enable row level security;

-- Check: one row, all true. Run SQL 0090 in the Supabase SQL editor.
select
  exists (select 1 from information_schema.columns where table_name = 'staff' and column_name = 'phone') as phone_ready,
  exists (select 1 from information_schema.columns where table_name = 'staff' and column_name = 'teams_upn') as teams_ready,
  exists (select 1 from information_schema.columns where table_name = 'staff' and column_name = 'day_delivery') as delivery_ready,
  exists (select 1 from information_schema.columns where table_name = 'staff' and column_name = 'active') as active_ready,
  exists (select 1 from information_schema.tables where table_name = 'employee_day_templates') as templates_ready,
  exists (select 1 from information_schema.tables where table_name = 'employee_day_packets') as packets_ready,
  exists (select 1 from information_schema.tables where table_name = 'employee_day_items') as items_ready;
