-- 0090: record a payment on an invoice (check, Rho, Stripe, Square) and stop its
-- past-due reminders.
--
-- payment_source gains 'check' and 'rho'. 'cash_check' and 'manual' stay.
-- payment_reference     : check number, Rho reference, Stripe payment id, or Square payment id.
-- payment_amount_cents  : amount recorded with that payment.
-- reminders_paused      : per-invoice pause. The reminder job skips a row when this is true.
--                        If Billing already added this column, "if not exists" keeps those values.
-- reminders_paused_at   : when reminders were paused. A payment sets both. The job also
--                        skips when this is set, so an older timestamp-only flag still counts.
-- receipt_sent_at       : when the CRM emailed the PAID receipt. A webhook retry sees this
--                        and does not send a second one. Cleared only if the send failed.
-- receipt_reference     : the payment reference that receipt was for.
--
-- Additive. Safe to run more than once. Run this in the Supabase SQL editor.
-- Nothing applies it automatically. Do not run it from the app.

alter table documents
  drop constraint if exists documents_payment_source_check;

alter table documents
  add constraint documents_payment_source_check
  check (
    payment_source is null
    or payment_source in ('stripe', 'square', 'manual', 'cash_check', 'check', 'rho')
  );

alter table documents add column if not exists payment_reference text;
alter table documents add column if not exists payment_amount_cents integer;
alter table documents add column if not exists reminders_paused boolean not null default false;
alter table documents add column if not exists reminders_paused_at timestamptz;
alter table documents add column if not exists receipt_sent_at timestamptz;
alter table documents add column if not exists receipt_reference text;

comment on column documents.payment_source is
  'How the document was marked paid: stripe, square, manual, cash_check, check, rho. Null until it is paid.';
comment on column documents.payment_reference is
  'Check number, Rho reference, Stripe payment id, or Square payment id for the payment that marked this invoice paid.';
comment on column documents.reminders_paused is
  'True: the past-due invoice reminder email is off for this invoice. A recorded payment sets it.';
comment on column documents.receipt_sent_at is
  'When the CRM emailed the customer a PAID receipt. Null until that email succeeds.';

-- Check: one row, reminders_paused boolean default false, and rho/check allowed.
select
  exists (
    select 1 from information_schema.columns
    where table_name = 'documents' and column_name = 'reminders_paused'
  ) as reminders_paused_ready,
  exists (
    select 1 from information_schema.columns
    where table_name = 'documents' and column_name = 'payment_reference'
  ) as payment_reference_ready,
  exists (
    select 1 from information_schema.columns
    where table_name = 'documents' and column_name = 'receipt_sent_at'
  ) as receipt_sent_at_ready,
  pg_get_constraintdef(oid) as payment_source_check
from pg_constraint
where conname = 'documents_payment_source_check';
