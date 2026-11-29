-- 0088: a Daily Rundown card Josh completes in Planner is written into the CRM once.
--
--   rundown_items.crm_logged_at   : when the CRM wrote the completion (job note or /log entry).
--                                   Null = not yet. Set once; never cleared.
--   rundown_items.crm_log_result  : what it did: job_note, lead_log, log, money_log (on /log only,
--                                   no Teams post, no job note) or not_owner (completed by someone
--                                   other than the plan owner; nothing written).
--   log_entries.rundown_item_id   : the rundown item a /log entry came from. Unique, so two syncs
--                                   running at once can't write the same entry twice.
--                                   (Job notes use job_notes.client_action_id, unique since 0076.)
--
-- Until this runs, the sync still marks cards done but writes nothing into the CRM, so nothing
-- repeats. After it runs, cards completed in the last 14 days are written on the next sync.
-- Additive and safe to re-run. No data is changed or deleted.

alter table rundown_items add column if not exists crm_logged_at timestamptz;
alter table rundown_items add column if not exists crm_log_result text;

create index if not exists rundown_items_crm_log_idx
  on rundown_items (done_at)
  where status = 'done' and done_source = 'planner' and crm_logged_at is null;

alter table log_entries add column if not exists rundown_item_id uuid references rundown_items (id) on delete set null;
create unique index if not exists log_entries_rundown_item_id_key on log_entries (rundown_item_id);

-- Check: one row, all true.
select
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'crm_logged_at') as crm_logged_at_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'crm_log_result') as crm_log_result_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'log_entries' and column_name = 'rundown_item_id') as log_link_ready,
  exists (select 1 from pg_indexes
          where tablename = 'log_entries' and indexname = 'log_entries_rundown_item_id_key') as log_unique_ready;
