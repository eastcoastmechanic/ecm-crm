-- 0089: approved Daily Rundown texts go out through Quo (step 4).
--
--   rundown_planner.quo_send_enabled_at : when Josh turned on "Send approved texts through Quo"
--                                         on /account. Null = off. Only text cards completed at
--                                         or after this time are sent; turning it off clears it.
--   rundown_items.send_claimed_at       : a sync run took this card to send it. Set with a
--                                         conditional update so only one run can send a card.
--   rundown_items.send_attempts         : tries so far (capped at 3 in code).
--   rundown_items.send_error            : why the last try failed or was refused (no consent,
--                                         opted out, no phone, Quo not set up, Quo's error).
--   rundown_items.quo_message_id        : Quo's message id (AC...) once sent.
--   (rundown_items.sent_at exists since 0087.)
--
-- Until this runs, nothing is ever sent: the toggle can't be saved and the sync doesn't read
-- these columns. Additive and safe to re-run. No data is changed or deleted.

alter table rundown_planner add column if not exists quo_send_enabled_at timestamptz;

alter table rundown_items add column if not exists send_claimed_at timestamptz;
alter table rundown_items add column if not exists send_attempts integer not null default 0;
alter table rundown_items add column if not exists send_error text;
alter table rundown_items add column if not exists quo_message_id text;

create index if not exists rundown_items_sent_at_idx on rundown_items (sent_at) where sent_at is not null;

-- Check: one row, all true.
select
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_planner' and column_name = 'quo_send_enabled_at') as toggle_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'send_claimed_at') as claim_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'send_attempts') as attempts_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'send_error') as error_ready,
  exists (select 1 from information_schema.columns
          where table_name = 'rundown_items' and column_name = 'quo_message_id') as message_id_ready;
