// Database for the Painted Shacks admin app: one SQLite file on the server.
// Uses Node's built-in SQLite (node:sqlite), so there are no packages to install.
"use strict";
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");

const SCHEMA = `
pragma journal_mode = wal;
pragma foreign_keys = on;
pragma busy_timeout = 5000;

create table if not exists staff (
  id          text primary key,
  email       text not null unique collate nocase,
  full_name   text not null,
  role        text not null default 'admin' check (role in ('admin','inspector')),
  pw_hash     text not null,
  disabled    integer not null default 0,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists sessions (
  token_hash  text primary key,
  staff_id    text not null references staff(id) on delete cascade,
  expires_at  integer not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists sponsors (
  id                  text primary key,
  name                text not null unique collate nocase,
  website             text,
  kind                text not null default 'unaffiliated' check (kind in ('for_profit','non_profit','unaffiliated','bitcoin_ekasi')),
  logo_url            text,
  support_in_kind     text,
  payment_status      text not null default 'never_paid' check (payment_status in ('paying','ongoing_in_kind','never_paid','lapsed')),
  should_request_sats integer not null default 0,
  last_contact        text,
  notes               text,
  created_at          text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists sponsor_contacts (
  id          text primary key,
  sponsor_id  text not null references sponsors(id) on delete cascade,
  name        text not null,
  email       text,
  chat        text,
  notes       text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists sponsor_payments (
  id            text primary key,
  sponsor_id    text not null references sponsors(id) on delete restrict,
  received_on   text not null,
  amount_sats   integer not null check (amount_sats >= 0),
  amount_zar    real,
  purpose       text not null default 'Painted Shacks',
  renews_on     text,
  show_publicly integer not null default 1,
  notes         text,
  created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists owners (
  id                    text primary key,
  full_name             text,
  phone                 text,
  age                   integer check (age is null or age between 10 and 110),
  occupation            text,
  lightning_address     text,
  show_address_publicly integer not null default 0,
  preferred_language    text not null default 'xh' check (preferred_language in ('xh','en','af')),
  active                integer not null default 1,
  joined_on             text,
  notes                 text,
  created_at            text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create unique index if not exists owners_lnaddr_uq on owners (lower(lightning_address)) where lightning_address is not null;

create table if not exists shacks (
  id                text primary key,
  shack_no          integer not null unique check (shack_no > 0),
  owner_id          text references owners(id) on delete set null,
  sponsor_id        text references sponsors(id) on delete set null,
  status            text not null default 'painted' check (status in ('painted','needs_repaint','to_replace','free_wall','removed')),
  needs_maintenance integer not null default 0,
  first_painted_on  text,
  photo_url         text,
  x_post_url        text,
  area              text,
  name              text,                 -- what owners call their shack; shown when they sign in to the app
  latitude          real,
  longitude         real,
  notes             text,
  created_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists shacks_owner_idx on shacks(owner_id);
create index if not exists shacks_sponsor_idx on shacks(sponsor_id);

-- Inspections. The id is made on the inspector's phone, so an inspection saved offline
-- and sent twice (bad signal) is only stored once.
create table if not exists inspections (
  id            text primary key,
  shack_id      text not null references shacks(id) on delete cascade,
  inspector_id  text references staff(id) on delete set null,
  inspected_on  text not null,
  paint         text not null check (paint in ('good','fading','damaged')),
  logo          text not null check (logo in ('yes','partly','no')),
  clean         text check (clean is null or clean in ('yes','partly','no')),   -- shack and yard clean? 'yes' passes the pay rule
  result        text not null check (result in ('good','touch_up','repaint')),
  notes         text,
  photo_count   integer not null default 0,
  video_count   integer not null default 0,   -- 1 when the inspector recorded a video (from 2026-12-14 a video is required)
  created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists inspections_shack_idx on inspections(shack_id, inspected_on);
create index if not exists inspections_inspector_idx on inspections(inspector_id, inspected_on);

-- Photo files live on disk in PHOTO_DIR (compressed JPEG made on the phone); this table only holds where.
create table if not exists inspection_photos (
  id            text primary key,
  inspection_id text not null references inspections(id) on delete cascade,
  label         text,
  file          text not null,
  bytes         integer not null,
  created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists inspection_photos_insp_idx on inspection_photos(inspection_id);

-- Inspection videos (2026-12-14: inspectors record a short video instead of taking photos).
-- Recorded small on the phone (about 480p, at most 30 seconds, about 2-4 MB); the file lives on disk next to the photos.
create table if not exists inspection_videos (
  id            text primary key,
  inspection_id text not null references inspections(id) on delete cascade,
  file          text not null,
  mime          text not null,
  bytes         integer not null,
  seconds       integer,
  created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists inspection_videos_insp_idx on inspection_videos(inspection_id);

-- ---------------------------------------------------------------- Lightning payouts to shack owners
-- One row of settings. Changes are kept in audit_log.
create table if not exists pay_settings (
  id                 integer primary key check (id = 1),
  sats_per_week      integer not null default 7000 check (sats_per_week between 1 and 1000000),
  max_weeks          integer not null default 4 check (max_weeks between 1 and 5),
  draft_days_before  integer not null default 2 check (draft_days_before between 0 and 14),
  batch_limit_sats   integer not null default 1200000 check (batch_limit_sats > 0),
  single_limit_sats  integer not null default 50000 check (single_limit_sats > 0),
  max_fee_sats       integer not null default 100 check (max_fee_sats >= 0),
  updated_at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
insert or ignore into pay_settings(id) values (1);

-- A batch = the monthly payout run (period set) or a hand-made group.
create table if not exists payout_batches (
  id          text primary key,
  period      text unique,                 -- '2026-12' for the monthly run
  title       text not null,
  pay_date    text,
  status      text not null default 'open' check (status in ('open','closed')),
  created_by  text,
  notes       text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One payment to one owner. Nothing is sent unless an admin approved it (approved_by + approved_at).
-- pending = waiting for approval, approved = queued to send, sending = sent to Blink (outcome being checked),
-- paid, failed (can be retried), cancelled.
create table if not exists payouts (
  id                text primary key,
  batch_id          text references payout_batches(id) on delete restrict,
  owner_id          text not null references owners(id) on delete restrict,
  period            text,
  reason            text not null default 'weekly_learning' check (reason in ('weekly_learning','bonus','correction','other')),
  weeks_earned      integer check (weeks_earned is null or weeks_earned between 0 and 5),
  amount_sats       integer not null check (amount_sats >= 0),
  note              text,
  lightning_address text,
  status            text not null default 'pending' check (status in ('pending','approved','sending','paid','failed','cancelled')),
  approved_by       text,
  approved_by_name  text,
  approved_at       text,
  payment_request   text,
  payment_hash      text,
  blink_tx_id       text,
  fee_sats          integer,
  paid_at           text,
  failure_reason    text,
  attempts          integer not null default 0,
  sending_since     text,
  created_by        text,
  created_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- An owner is paid for learning only once per month.
create unique index if not exists payouts_learning_once on payouts(owner_id, period) where reason = 'weekly_learning' and status <> 'cancelled';
create unique index if not exists payouts_hash_uq on payouts(payment_hash) where payment_hash is not null;
create index if not exists payouts_batch_idx on payouts(batch_id);
create index if not exists payouts_status_idx on payouts(status);

-- Every try to send a payout, for checking and retries.
create table if not exists payout_attempts (
  id            integer primary key autoincrement,
  payout_id     text not null references payouts(id) on delete cascade,
  at            text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  payment_hash  text,
  result        text not null,
  message       text
);
create index if not exists payout_attempts_idx on payout_attempts(payout_id);

-- Last check of each owner's Lightning address (works for any wallet, not only Blink).
create table if not exists address_checks (
  owner_id    text primary key references owners(id) on delete cascade,
  address     text not null,
  ok          integer not null,
  message     text,
  min_sats    integer,
  max_sats    integer,
  checked_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ---------------------------------------------------------------- Owner learning app (/learn)
-- One row of settings for lessons and quizzes.
create table if not exists learn_settings (
  id               integer primary key check (id = 1),
  questions_shown  integer not null default 4 check (questions_shown between 1 and 20),
  pass_correct     integer not null default 3 check (pass_correct between 1 and 20),
  one_per_week     integer not null default 1,
  total_weeks      integer not null default 104 check (total_weeks between 1 and 104),
  start_date       text default '2026-12-01',  -- week 1 opens on this day (SA time); empty = open now
  demo_weeks       integer not null default 2, -- practice mode on the sign-in page: first N weeks, no sats; 0 = off
  data_address     text default 'bitcoinekasi@blink.sv', -- owners pay here for SateNet data vouchers ("Buy data" in the owner app); empty = no button
  data_voucher_sats integer not null default 500,           -- price of one voucher in sats
  data_voucher_rand integer not null default 5,             -- what one voucher is worth in rand (shown to owners)
  updated_at       text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
insert or ignore into learn_settings(id) values (1);

-- One lesson per week of the course (104 weeks = 13 terms of 8: 7 lessons, then a review week).
-- Owners only see published lessons; an admin publishes after checking.
-- kind 'review': no new reading; its quiz uses the questions of the lessons earlier in the same term.
create table if not exists lessons (
  id                 text primary key,
  week_no            integer not null unique check (week_no between 1 and 104),
  kind               text not null default 'lesson' check (kind in ('lesson','review')),
  title              text not null,
  body               text not null default '',
  status             text not null default 'draft' check (status in ('draft','published')),
  source             text,
  published_at       text,
  published_by_name  text,
  updated_by_name    text,
  created_at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Pictures in lessons. Files are JPEGs on disk in LESSON_PIC_DIR.
create table if not exists lesson_pictures (
  id          text primary key,
  lesson_id   text not null references lessons(id) on delete cascade,
  file        text not null,
  bytes       integer not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Quiz questions. choices is a JSON list of strings, answer is the index of the right one.
create table if not exists quiz_questions (
  id          text primary key,
  lesson_id   text not null references lessons(id) on delete cascade,
  sort        integer not null default 0,
  question    text not null,
  choices     text not null,
  answer      integer not null check (answer >= 0),
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists quiz_questions_lesson_idx on quiz_questions(lesson_id, sort);

-- Owner sign-in for the learning app: shack number (or phone) + a 6-digit PIN an admin gives them.
create table if not exists owner_logins (
  owner_id       text primary key references owners(id) on delete cascade,
  pin_hash       text not null,
  failed         integer not null default 0,
  locked_until   integer not null default 0,
  disabled       integer not null default 0,
  last_login_at  text,
  created_at     text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create table if not exists owner_sessions (
  token_hash  text primary key,
  owner_id    text not null references owners(id) on delete cascade,
  expires_at  integer not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Reading progress per owner and week.
create table if not exists lesson_reads (
  owner_id         text not null references owners(id) on delete cascade,
  week_no          integer not null,
  lesson_id        text references lessons(id) on delete set null,
  first_opened_at  text not null,
  last_opened_at   text not null,
  read_done_at     text,
  primary key (owner_id, week_no)
);

-- Every quiz an owner started. The server picks the questions, so the phone never sees the answers first.
create table if not exists quiz_attempts (
  id            text primary key,
  owner_id      text not null references owners(id) on delete cascade,
  week_no       integer not null,
  lesson_id     text references lessons(id) on delete set null,
  question_ids  text not null,
  orders        text,                      -- how each question's answers were shuffled on the phone
  started_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  submitted_at  text,
  score         integer,
  total         integer not null,
  passed        integer,
  answers       text
);
create index if not exists quiz_attempts_owner_idx on quiz_attempts(owner_id, week_no);

-- A finished week (lesson read + quiz passed). This is what payouts count: 7,000 sats per row.
-- pay_period = the monthly payout it belongs to (finishing on or after the draft day counts for next month).
create table if not exists lesson_completions (
  owner_id      text not null references owners(id) on delete cascade,
  week_no       integer not null,
  lesson_id     text references lessons(id) on delete set null,
  completed_on  text not null,
  completed_at  text not null,
  pay_period    text not null,
  passed        integer not null default 1,
  score         integer,
  total         integer,
  primary key (owner_id, week_no)
);
create index if not exists lesson_completions_period_idx on lesson_completions(pay_period, owner_id);

create table if not exists audit_log (
  id          integer primary key autoincrement,
  at          text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  staff_id    text,
  staff_email text,
  table_name  text not null,
  row_id      text,
  action      text not null,
  before      text,
  after       text
);
`;

function open(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // 2026-11-27: owners are paid only when the lesson is done AND the shack passed a cleaning check.
  if (!db.prepare("select 1 from pragma_table_info('inspections') where name = 'video_count'").get())
    db.exec("alter table inspections add column video_count integer not null default 0");
  if (!db.prepare("select 1 from pragma_table_info('inspections') where name = 'clean'").get())
    db.exec("alter table inspections add column clean text check (clean is null or clean in ('yes','partly','no'))");
  if (!db.prepare("select 1 from pragma_table_info('pay_settings') where name = 'clean_window_days'").get()) {
    db.exec("alter table pay_settings add column require_clean integer not null default 1");
    db.exec("alter table pay_settings add column clean_window_days integer not null default 35 check (clean_window_days between 7 and 366)");
  }
  if (!db.prepare("select 1 from pragma_table_info('payouts') where name = 'clean_override_note'").get()) {
    db.exec("alter table payouts add column clean_override_note text");
    db.exec("alter table payouts add column clean_override_by text");
  }
  // 2026-11-30: a monthly data bonus on top of the learning sats, so owners can buy their own SateNet data
  // (they pay bitcoinekasi@blink.sv over Lightning from their wallet). Kept on each payout as it was when drafted.
  if (!db.prepare("select 1 from pragma_table_info('pay_settings') where name = 'data_bonus_sats'").get())
    db.exec("alter table pay_settings add column data_bonus_sats integer not null default 2000 check (data_bonus_sats between 0 and 100000)");
  if (!db.prepare("select 1 from pragma_table_info('payouts') where name = 'data_bonus_sats'").get())
    db.exec("alter table payouts add column data_bonus_sats integer not null default 0");
  // 2026-11-24: the "Roof and walls" check was removed from inspections.
  if (db.prepare("select 1 from pragma_table_info('inspections') where name = 'structure'").get())
    db.exec("alter table inspections drop column structure");
  // 2026-11-25: weeks on a learning payout come from the owner app unless an admin changed them by hand.
  if (!db.prepare("select 1 from pragma_table_info('payouts') where name = 'weeks_by_admin'").get())
    db.exec("alter table payouts add column weeks_by_admin integer not null default 0");
  // 2026-11-25: pay day for one month can be moved off the last Friday. December 2026 is paid on Wed 30 Dec (not Christmas).
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'paydays'").get()) {
    db.exec(`create table paydays (
      period      text primary key check (period glob '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      pay_date    text not null,
      set_by_name text,
      updated_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    db.prepare("insert into paydays(period, pay_date, set_by_name) values ('2026-12', '2026-12-30', 'Luthando')").run();
  }
  // 2026-11-25: owners pick their shack by name when they sign in to the learning app.
  if (!db.prepare("select 1 from pragma_table_info('shacks') where name = 'name'").get())
    db.exec("alter table shacks add column name text");
  // 2026-11-25: practice mode on the owner app's sign-in page (first weeks, no sign-in, no sats). 0 = off.
  if (!db.prepare("select 1 from pragma_table_info('learn_settings') where name = 'demo_weeks'").get())
    db.exec("alter table learn_settings add column demo_weeks integer not null default 2");
  // 2026-11-25: the learning programme starts on 1 December 2026.
  if (!db.prepare("select 1 from pragma_table_info('learn_settings') where name = 'start_date'").get())
    db.exec("alter table learn_settings add column start_date text default '2026-12-01'");
  // 2026-11-25: the public dashboard's place name and its map of sections (JCC Camp: Zinyoka and Asazani).
  // sections = JSON list of {name, lat, lng, radius_m}. Shacks are put in a section by their "area".
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'dash_map'").get()) {
    db.exec(`create table dash_map (
      id          integer primary key check (id = 1),
      place_name  text not null default 'JCC Camp, Mossel Bay',
      sections    text not null default '[]',
      updated_by  text,
      updated_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    db.prepare("insert into dash_map(id, sections, updated_by) values (1, ?, 'Luthando')")
      .run(JSON.stringify([{ name: "Zinyoka", lat: null, lng: null, radius_m: 120 }, { name: "Asazani", lat: null, lng: null, radius_m: 90 }]));
  }
  // 2026-11-27: the parts of the public report (/dashboard) that used to come from the 25 Nov draft, now typed in the admin app
  // (Public report page). Everything in these tables is meant to be public. A value left empty keeps the draft's text on the page.
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'report_settings'").get()) {
    db.exec(`create table report_settings (
      id                 integer primary key check (id = 1),
      agreements_signed  integer check (agreements_signed >= 0),
      agreement_url      text,
      carried_over_sats  integer check (carried_over_sats >= 0),
      pending_walls      integer check (pending_walls >= 0),
      pending_note       text,
      review_walls       integer check (review_walls >= 0),
      review_note        text,
      questions          text,
      show_draft_note    integer not null default 1,
      updated_by         text,
      updated_at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    db.prepare("insert into report_settings(id, questions) values (1, ?)").run([
      "The status names, especially how thank-you walls are described.",
      "Whether amounts show for each partner or only as totals.",
      "Payouts to families: the total paid and the number of households together reveal the amount per family. Show both, or only one?",
      "How each family's photo consent is recorded.",
      "Who updates the information, and how often.",
      "Hosting on a bitcoinekasi.com subdomain."].join("\n"));
    // Costs (paint, class venue, outreach) and money in that isn't a sponsor payment (donations, other).
    db.exec(`create table report_entries (
      id           text primary key,
      entry_date   text not null,
      direction    text not null check (direction in ('out','in')),
      category     text not null default 'other' check (category in ('paint','running','partnerships','donation','other')),
      what         text not null,
      amount_sats  integer not null check (amount_sats > 0),
      proof_url    text,
      created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    // A partner's video post and its reach (one row per sponsor).
    db.exec(`create table partner_posts (
      id            text primary key,
      sponsor_id    text not null unique references sponsors(id) on delete cascade,
      video_on      text,
      video_x_url   text,
      video_nostr_url text,
      impressions   integer check (impressions >= 0),
      views         integer check (views >= 0),
      coming_soon   integer not null default 0,
      note          text,
      created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  }
  // 2026-11-27: a public proof link (transaction or invoice) on each sponsor payment, shown on the report's ledger.
  if (!db.prepare("select 1 from pragma_table_info('sponsor_payments') where name = 'proof_url'").get())
    db.exec("alter table sponsor_payments add column proof_url text");
  // 2026-12-11 (Hermann): a cost can be tagged to one wall, so that wall's paid partner sees it on its page under "Where your sats went".
  if (db.prepare("select 1 from sqlite_master where type = 'table' and name = 'report_entries'").get() &&
      !db.prepare("select 1 from pragma_table_info('report_entries') where name = 'shack_id'").get())
    db.exec("alter table report_entries add column shack_id text references shacks(id) on delete set null");
  // 2026-12-14 (Luthando): each family's own payouts from before the app (attendance register), so a paid partner sees every
  // payment to the family on its wall, not only the ones sent from the app. Typed or imported by an admin.
  db.exec(`create table if not exists family_past_payouts (
    id          text primary key,
    owner_id    text not null references owners(id) on delete cascade,
    period      text not null check (period glob '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
    paid_on     text not null,
    amount_sats integer not null check (amount_sats >= 0),
    weeks       integer,
    created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique (owner_id, period))`);
  // 2026-11-27: monthly payouts to families made before the payout screen existed (from the attendance register sheet,
  // one tab per month). Totals only, never per family. Shown on the public report next to payouts sent from the app.
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'past_payouts'").get()) {
    db.exec(`create table past_payouts (
      id           text primary key,
      period       text not null unique check (period glob '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      paid_on      text not null,
      households   integer not null check (households >= 0),
      amount_sats  integer not null check (amount_sats >= 0),
      proof_url    text,
      created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    // Counted from the register: each family paid 28,000 sats (4 weeks) that month.
    const ins = db.prepare("insert into past_payouts(id, period, paid_on, households, amount_sats) values (?,?,?,?,?)");
    for (const [period, paid_on, n] of [["2026-05", "2026-05-08", 8], ["2026-06", "2026-06-30", 10], ["2026-07", "2026-07-30", 10],
      ["2026-08", "2026-08-27", 7], ["2026-09", "2026-09-24", 6], ["2026-10", "2026-10-29", 8], ["2026-11", "2026-11-25", 5]])
      ins.run(require("node:crypto").randomUUID(), period, paid_on, n, n * 28000);
  }
  // 2026-11-27: paid partners sign in to /dashboard/partners/ to follow each family's lessons and inspections (server/partner.js).
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'partner_logins'").get()) {
    db.exec(`create table partner_logins (
      id            text primary key,
      sponsor_id    text not null references sponsors(id) on delete cascade,
      email         text not null unique collate nocase,
      pw_hash       text not null,
      disabled      integer not null default 0,
      last_login_at text,
      created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
    db.exec(`create table partner_sessions (
      token_hash  text primary key,
      login_id    text not null references partner_logins(id) on delete cascade,
      expires_at  integer not null)`);
  }
  // One-time data fixes asked for by the team. Each runs once (remembered in data_fixes), so a later change in admin is never undone.
  db.exec("create table if not exists data_fixes (key text primary key, done_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  const fixOnce = (key, fn) => { if (!db.prepare("select 1 from data_fixes where key = ?").get(key)) { fn(); db.prepare("insert into data_fixes(key) values (?)").run(key); } };
  // 2026-12-02 (Luthando): the Africa Bitcoin Conference logo was painted over. Its wall is now free for a new partner.
  fixOnce("2026-12-02-abc-wall-free", () => {
    db.prepare(`update shacks set sponsor_id = null, status = 'free_wall', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                where sponsor_id in (select id from sponsors where lower(trim(name)) in ('africa bitcoin conference', 'abc'))`).run();
  });
  // 2026-12-02 (Luthando, again): Casa is a paid partner. The sheet had it as in-kind.
  fixOnce("2026-12-02-casa-paying", () => {
    db.prepare("update sponsors set payment_status = 'paying', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where lower(trim(name)) = 'casa'").run();
  });
  // 2026-12-02 (Luthando): Voltage's hosting stopped in August 2026 and they declined to continue. Not a partner now.
  fixOnce("2026-12-02-voltage-not-partner", () => {
    db.prepare("update sponsors set payment_status = 'never_paid', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where lower(trim(name)) = 'voltage' and payment_status = 'ongoing_in_kind'").run();
  });
  // 2026-12-02 (Luthando): Voltage declined to continue, so its wall is open for a new partner ("To replace" keeps the logo name until repainted).
  fixOnce("2026-12-02-voltage-wall-open", () => {
    db.prepare(`update shacks set status = 'to_replace', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                where status = 'painted' and sponsor_id in (select id from sponsors where lower(trim(name)) = 'voltage')`).run();
  });
  // 2026-12-03 (Luthando): show the ABC logo the same way as Voltage: still on the wall, which is open for a new partner ("To replace").
  fixOnce("2026-12-03-abc-wall-to-replace", () => {
    const abc = db.prepare("select id from sponsors where lower(trim(name)) in ('africa bitcoin conference', 'abc') order by name limit 1").get();
    if (abc) db.prepare(`update shacks set sponsor_id = ?, status = 'to_replace', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                         where shack_no = 30 and sponsor_id is null and status = 'free_wall'`).run(abc.id);
  });
  // 2026-12-03 (Luthando): fuller reach numbers for each partner's post (from X analytics) and the partner's storytelling series.
  // Only that paid partner sees them (partner.js). story: one post per line, "Title | date or 'coming soon' | link".
  if (!db.prepare("select 1 from pragma_table_info('partner_posts') where name = 'story'").get())
    db.exec(["engagements", "likes", "reposts", "replies", "bookmarks", "profile_visits", "new_followers"].map(c => `alter table partner_posts add column ${c} integer;`).join(" ") +
      " alter table partner_posts add column engagement_rate real; alter table partner_posts add column view_rate real;" +
      " alter table partner_posts add column reach_context text; alter table partner_posts add column story text;");
  // 2026-12-03 (Luthando): Aqua & JAN3's partner report (X analytics, 9 Jul - 5 Aug 2026) for their announcement post of 15 Jul 2026.
  fixOnce("2026-12-03-aqua-report", () => {
    const sp = db.prepare("select id from sponsors where lower(name) like 'aqua%' order by name limit 1").get();
    if (!sp) return;
    if (!db.prepare("select 1 from partner_posts where sponsor_id = ?").get(sp.id))
      db.prepare("insert into partner_posts(id, sponsor_id, video_on, video_x_url) values (?, ?, '2026-07-15', 'https://x.com/BitcoinEkasi/status/2077407843066536261')").run(require("node:crypto").randomUUID(), sp.id);
    db.prepare(`update partner_posts set impressions = 11820, views = 2745, engagements = 146, likes = 69, reposts = 19, replies = 4, bookmarks = 5,
                profile_visits = 7, new_followers = 1, engagement_rate = 1.2, view_rate = 23,
                reach_context = 'The best post on Bitcoin Ekasi''s X account in those 4 weeks, with 4.3 times the impressions of the next one (X analytics, 9 Jul to 5 Aug 2026).',
                story = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where sponsor_id = ?`).run([
      "The Announcement | 2026-07-15 | https://x.com/BitcoinEkasi/status/2077407843066536261",
      "The Shack Owner's Story | coming soon",
      "The Family's Story | about January 2027",
      "Reflections on Impact | about April 2027"].join("\n"), sp.id);
  });
  // 2026-12-02 (Luthando): Casa's website, when admin has none yet.
  fixOnce("2026-12-02-casa-website", () => {
    db.prepare("update sponsors set website = 'https://casa.io/' where lower(trim(name)) = 'casa' and (website is null or trim(website) = '')").run();
  });
  // Casa's website may hold something that isn't a link (e.g. "-" or "Casa"); set it unless it already is a web address.
  fixOnce("2026-12-02-casa-website-2", () => {
    db.prepare("update sponsors set website = 'https://casa.io/' where lower(trim(name)) = 'casa' and (website is null or trim(website) not like '%.%')").run();
  });
  // 2026-12-02 (Luthando): Casa sponsors with a Casa Premium security plan worth $2,100 a year, not sats. Shown under Sponsor funding
  // as 0 sats ("In kind"), so the sats total stays what was really received. Dates are a guess (Casa's video post); change them in admin.
  fixOnce("2026-12-02-casa-plan-funding", () => {
    const casa = db.prepare("select id from sponsors where lower(trim(name)) = 'casa'").get();
    if (!casa || db.prepare("select 1 from sponsor_payments where sponsor_id = ?").get(casa.id)) return;
    db.prepare(`insert into sponsor_payments(id, sponsor_id, received_on, amount_sats, purpose, renews_on, notes) values (?, ?, '2026-11-18', 0, ?, '2027-11-18', ?)`)
      .run(require("node:crypto").randomUUID(), casa.id, "Casa Premium security plan (in kind)",
        "Given as a service, not sats: 5-key vault, onboarding hardware package, priority video support, shared accounts, video verification, Guardian Mode, Advisory Team. Dates set from the video post (18 Nov 2026); check them.");
  });
  // 2026-12-02 (Luthando): Aqua's video link pointed to a January 2024 post. This year's is the 15 July 2026 one.
  fixOnce("2026-12-02-aqua-video-2026", () => {
    const url = "https://x.com/BitcoinEkasi/status/2077407843066536261";
    const aqua = db.prepare("select id from sponsors where lower(name) like 'aqua%'").get();
    if (!aqua) return;
    db.prepare("update shacks set x_post_url = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where sponsor_id = ? and (x_post_url is null or x_post_url like '%/1746187906727743661%')").run(url, aqua.id);
    const post = db.prepare("select id, video_x_url from partner_posts where sponsor_id = ?").get(aqua.id);
    if (!post) db.prepare("insert into partner_posts(id, sponsor_id, video_on, video_x_url) values (?, ?, '2026-07-15', ?)").run(require("node:crypto").randomUUID(), aqua.id, url);
    else if (!post.video_x_url || post.video_x_url.includes("1746187906727743661"))
      db.prepare("update partner_posts set video_x_url = ?, video_on = '2026-07-15', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?").run(url, post.id);
  });
  // 2026-12-02 (Luthando): partners are promised a photo post as well as a video post. Links shown on the report.
  if (!db.prepare("select 1 from pragma_table_info('partner_posts') where name = 'photo_x_url'").get())
    db.exec("alter table partner_posts add column photo_on text; alter table partner_posts add column photo_x_url text; alter table partner_posts add column photo_nostr_url text;");
  // 2026-12-09 (Luthando): Casa's partner report (X analytics, 11 Nov - 8 Dec 2026) for "Meet Mpho", 18 Nov 2026. Private to Casa.
  // Extra parts of a report (comparison table, viewers by country, ...) go in partner_posts.details as JSON.
  if (!db.prepare("select 1 from pragma_table_info('partner_posts') where name = 'details'").get())
    db.exec("alter table partner_posts add column details text");
  fixOnce("2026-12-09-casa-report", () => {
    const sp = db.prepare("select id from sponsors where lower(trim(name)) = 'casa'").get();
    if (!sp) return;
    const url = "https://x.com/BitcoinEkasi/status/2123060784230002917";
    if (!db.prepare("select 1 from partner_posts where sponsor_id = ?").get(sp.id))
      db.prepare("insert into partner_posts(id, sponsor_id) values (?, ?)").run(require("node:crypto").randomUUID(), sp.id);
    db.prepare(`update partner_posts set video_on = '2026-11-18', video_x_url = ?, impressions = 1139, views = 410, engagements = 73, likes = 37, reposts = 10,
                replies = 4, bookmarks = 1, profile_visits = 8, new_followers = null, engagement_rate = 6.4, view_rate = 36, coming_soon = 0,
                reach_context = 'Seen 1.7 times as often as the typical post on Bitcoin Ekasi''s X account in the same four weeks: 7th of 67 posts by impressions, 9th by engagements and by likes (X analytics, 11 Nov to 8 Dec 2026).',
                story = ?, details = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where sponsor_id = ?`)
      .run(url, "Meet Mpho | 2026-11-18 | " + url, "{\"quote\": \"Meet Mpho, whose home in JCC Township carries the @CasaHODL logo as one of our Painted Shacks.\", \"extra\": [[\"Post expands\", 13, \"opened the post to read it in full\"], [\"Average watch time\", \"0:27\", \"half the video's length (54-second video)\"], [\"Total watch time\", \"5.5 hrs\", \"time spent watching Mpho's story\"], [\"Viewers outside South Africa\", \"83%\", \"of video viewers\"]], \"compare\": [[\"Engagement rate\", \"6.4%\", \"3.0% account average\", \"2.1x\"], [\"View rate\", \"36%\", \"27% across 24 video posts\", \"3rd of 24\"], [\"Engagements\", \"73\", \"29 on the typical post\", \"2.5x\"], [\"Likes\", \"37\", \"17 on the typical post\", \"2.2x\"], [\"Reposts\", \"10\", \"6 on the typical post\", \"1.7x\"], [\"Impressions\", \"1,139\", \"662 on the typical post\", \"1.7x\"]], \"compare_note\": \"Typical post: the middle value of all 67 posts published between 11 Nov and 8 Dec 2026. Account average engagement rate: all account engagements divided by all account impressions.\", \"countries\": [[\"United States\", 31.3], [\"South Africa\", 17.0], [\"United Kingdom\", 4.1], [\"Spain\", 3.6], [\"Other countries\", 44.0]], \"countries_note\": \"Compared with the account's usual audience over the same 28 days, the United States share of viewers rose from 12% to 31%. South Africa, normally our biggest audience, made up 17% of this video's viewers.\", \"snapshot\": \"Account snapshot (11 Nov to 8 Dec 2026): 67 posts, 77.6K impressions, 291 new followers, 3.0% average engagement rate.\", \"source\": \"Every figure comes from Bitcoin Ekasi's X analytics (11 Nov to 8 Dec 2026). We're happy to share the raw exports or go through the numbers with you on a screen-share.\"}", sp.id);
  });
  // 2026-12-09 (Luthando): page 2 of Aqua & JAN3's report: what each story post is about, the sponsorship, top 5 posts, 48-hour reach.
  // Left out on purpose: "Tier 3" (no partner tiers) and classes at the Ekasi centre (learning is in the app now).
  fixOnce("2026-12-09-aqua-report-2", () => {
    const sp = db.prepare("select id from sponsors where lower(name) like 'aqua%' order by name limit 1").get();
    if (!sp || !db.prepare("select 1 from partner_posts where sponsor_id = ?").get(sp.id)) return;
    db.prepare("update partner_posts set details = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where sponsor_id = ?").run("{\"story_desc\": [\"Introducing the shack owner and family alongside the partner.\", \"Their first-hand experience learning about Bitcoin.\", \"Bitcoin as a medium of exchange, and their thinking on Bitcoin as savings.\", \"The owner, family and community reflect on a year of taking part.\"], \"about\": \"Aqua & JAN3's contribution is a once-off payment covering 12 months. A large part goes straight into the monthly Bitcoin reward earned by the family on your wall; the rest covers painting the wall, upkeep and the monthly inspections. To earn their reward, the family finishes the weekly lessons in the Painted Shacks app and keeps their home and yard clean, both checked and recorded. Renewal opens from month 9 of the term.\", \"top_posts\": [[\"Jul 15\", \"Aqua & JAN3 partnership announcement\", \"11,820\", \"146\", 1], [\"Jul 28\", \"Fedimint transaction, Kenya federation\", \"2,733\", \"117\", 0], [\"Jul 25\", \"Surfer Kids at Victoria Bay trials\", \"1,573\", \"37\", 0], [\"Jul 20\", \"Forbes Africa feature write-up\", \"1,546\", \"61\", 0], [\"Jul 9\", \"Pan African Bitcoin Tour 2026\", \"1,386\", \"110\", 0]], \"top_note\": \"Top 5 posts on Bitcoin Ekasi's X account in the four weeks, by impressions. This post drew 4.3 times the impressions of the next-best one.\", \"curve\": [[\"Jul 15 (post day)\", 1764], [\"Jul 16\", 5231], [\"Jul 17\", 5063]], \"curve_note\": \"Account-wide daily impressions. They kept climbing for two full days after posting: Jul 16 and Jul 17 alone match roughly the post's whole lifetime total, which points to people sharing it rather than a one-day spike.\", \"snapshot\": \"Account snapshot (9 Jul to 5 Aug 2026): 29.1K followers, 4.1K verified, 14.3K active, 44.2K account impressions, 1.5% average engagement rate.\", \"source\": \"Source: Bitcoin Ekasi's X analytics, 9 Jul to 5 Aug 2026.\"}", sp.id);
  });
  // 2026-12-02 (Luthando, reviewer's points): draft questions and draft note off; spellings; commission line without a name; Sparrow paid.
  fixOnce("2026-12-02-review-5-points", () => {
    db.prepare("update report_settings set questions = null, show_draft_note = 0 where id = 1").run();
    const rename = db.prepare("update sponsors set name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where lower(replace(name, ' ', '')) = ?");
    for (const [name, key] of [["Aqua & JAN3", "aqua&jan3"], ["Einundzwanzig", "einundzwanzig"], ["SeedSigner", "seedsigner"],
                               ["BTC Map", "btcmap"], ["Bitcoin for Fairness", "bitcoinforfairness"]]) rename.run(name, key);
    db.prepare("update report_entries set what = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where lower(what) like '%commission%'")
      .run("Partnership commission (30% of Fedi's sponsorship)");
    // Sparrow paid $180 on 2 Dec 2026: a paid partner now. The payment itself (sats received) is typed in admin.
    db.prepare("update sponsors set payment_status = 'paying', website = coalesce(nullif(trim(website), ''), 'https://sparrowwallet.com/') where lower(trim(name)) = 'sparrow'").run();
  });
  // 2026-12-02 (Luthando): sats everywhere. No fiat on public pages; a partner may see the dollar value of their own payment
  // when it was received, as a small note on their private page only (usd_when_received, optional).
  if (!db.prepare("select 1 from pragma_table_info('sponsor_payments') where name = 'usd_when_received'").get())
    db.exec("alter table sponsor_payments add column usd_when_received real");
  fixOnce("2026-12-02-sats-only-text", () => {
    db.prepare("update sponsor_payments set purpose = 'Casa Premium security plan (in kind)' where purpose like 'Casa Premium security plan%'").run();
    db.prepare("update sponsor_payments set usd_when_received = 2100 where purpose = 'Casa Premium security plan (in kind)' and usd_when_received is null").run();
    db.prepare("update report_entries set what = 'Partnership commission (30% of Fedi''s sponsorship)' where what like 'Partnership commission (30% of Fedi%'").run();
    db.prepare("update sponsor_payments set usd_when_received = 180 where usd_when_received is null and sponsor_id in (select id from sponsors where lower(trim(name)) = 'sparrow') and received_on >= '2026-12-01'").run();
  });
  // 2026-12-02 (Luthando, Hermann's idea): an owner's Lightning address shows publicly once they have finished a lesson in the app,
  // so anyone can send them sats. show_address_publicly is now an opt-out (on unless an admin turns it off). Phones stay private.
  fixOnce("2026-12-02-ln-public-after-lesson", () => { db.prepare("update owners set show_address_publicly = 1").run(); });
  // 2026-12-02 (Luthando): the 24 Nov 2026 inspection of shack #1 (Aqua & JAN3) was only a test. Remove it and its photo records.
  fixOnce("2026-12-02-remove-test-inspection-shack-1", () => {
    const ids = db.prepare("select i.id from inspections i join shacks s on s.id = i.shack_id where s.shack_no = 1 and i.inspected_on = '2026-11-24'").all().map(r => r.id);
    for (const id of ids) { db.prepare("delete from inspection_photos where inspection_id = ?").run(id); db.prepare("delete from inspection_videos where inspection_id = ?").run(id); db.prepare("delete from inspections where id = ?").run(id); }
  });
  // 2026-12-02 (Luthando): no payment is pending (the one that was, Sparrow, has paid). Clear the "Payment pending" row.
  fixOnce("2026-12-02-no-payment-pending", () => {
    db.prepare("update report_settings set pending_walls = 0, pending_note = null").run();
  });
  // 2026-12-02 (Luthando): Casper and Mural are graffiti Bitcoin Ekasi paid an artist to paint, so they are Bitcoin Ekasi walls, not thank-you walls.
  fixOnce("2026-12-02-casper-mural-ekasi", () => {
    db.prepare("update sponsors set kind = 'bitcoin_ekasi' where lower(trim(name)) in ('casper', 'caspei', 'mural')").run();
  });
  // 2026-11-30: one private link per paid sponsor (Hermann's idea), e.g. /painted-shacks-paid-partner-aqua, with its own password.
  // Replaces the email sign-ins above (partner_logins is no longer used). Old partner sessions are dropped, so partners sign in again.
  // 2026-12-03 (Luthando): one public wall photo per shack for the report's Photos section. Admin picks an inspection photo or uploads one.
  // Files live in PHOTO_DIR/public/<id>.jpg. Shown by logo name only, never a family name.
  db.exec(`create table if not exists wall_photos (
    shack_id   text primary key references shacks(id) on delete cascade,
    id         text not null unique,
    file       text not null,
    bytes      integer not null,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);
  if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = 'partner_links'").get()) {
    db.exec(`create table partner_links (
      sponsor_id    text primary key references sponsors(id) on delete cascade,
      slug          text not null unique collate nocase check (length(slug) between 2 and 40 and slug not glob '*[^a-z0-9-]*'),
      pw_hash       text not null,
      last_login_at text,
      created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
      drop table if exists partner_sessions;
      create table partner_sessions (
      token_hash  text primary key,
      sponsor_id  text not null references partner_links(sponsor_id) on delete cascade,
      expires_at  integer not null);`);
  }
  // 2026-11-30: "Buy data" in the owner app: owners pay Bitcoin Ekasi in sats for SateNet data vouchers.
  if (!db.prepare("select 1 from pragma_table_info('learn_settings') where name = 'data_address'").get())
    db.exec(`alter table learn_settings add column data_address text default 'bitcoinekasi@blink.sv';
             alter table learn_settings add column data_voucher_sats integer not null default 500;
             alter table learn_settings add column data_voucher_rand integer not null default 5;`);
  // 2026-11-27: the course grows from 20 to 104 weeks (two years) with review weeks. SQLite can't change a check, so rebuild.
  const sqlOf = t => db.prepare("select sql from sqlite_master where type = 'table' and name = ?").get(t).sql;
  if (/between 1 and 60/.test(sqlOf("lessons")) || /between 1 and 60/.test(sqlOf("learn_settings"))) {
    const newSql = t => SCHEMA.match(new RegExp(`create table if not exists ${t} \\(([\\s\\S]*?)\\n\\);`))[1];
    db.exec("pragma foreign_keys = off");
    try {
      db.exec("begin");
      for (const t of ["lessons", "learn_settings"]) {
        const cols = db.prepare(`select name from pragma_table_info('${t}')`).all().map(c => c.name).join(", ");
        db.exec(`create table ${t}_new (${newSql(t)}\n)`);
        db.exec(`insert into ${t}_new (${cols}) select ${cols} from ${t}`);
        db.exec(`drop table ${t}`);
        db.exec(`alter table ${t}_new rename to ${t}`);
      }
      db.exec("update learn_settings set total_weeks = 104 where total_weeks = 20");
      const bad = db.prepare("pragma foreign_key_check").all();
      if (bad.length) throw new Error("foreign key check failed: " + JSON.stringify(bad.slice(0, 3)));
      db.exec("commit");
    } catch (e) { db.exec("rollback"); throw e; } finally { db.exec("pragma foreign_keys = on"); }
  }
  // 2026-12-03 (Luthando): a logo picture per sponsor, uploaded in admin and shown next to the name on the public pages.
  // Files live in PHOTO_DIR/logos/<id>.png or .jpg (shrunk in the browser before upload).
  db.exec(`create table if not exists sponsor_logos (
    sponsor_id text primary key references sponsors(id) on delete cascade,
    id         text not null unique,
    file       text not null,
    type       text not null check (type in ('image/png', 'image/jpeg')),
    bytes      integer not null,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);
  // 2026-12-03 (Luthando): the Blink logo is painted on a wall too, so it becomes wall 42 (next free number), with its Drive photo below.
  // No owner yet (add one in admin). Waits until the walls are in the app, so a new empty install doesn't get it as wall 1.
  if (db.prepare("select count(*) n from shacks").get().n) fixOnce("2026-12-03-blink-wall", () => {
    let sp = db.prepare("select id from sponsors where lower(trim(name)) = 'blink'").get();
    if (!sp) { sp = { id: require("node:crypto").randomUUID() };
      db.prepare("insert into sponsors(id, name, website, kind) values (?, 'Blink', 'https://www.blink.sv/', 'for_profit')").run(sp.id); }
    if (db.prepare("select 1 from shacks where sponsor_id = ?").get(sp.id)) return;
    const no = db.prepare("select coalesce(max(shack_no), 0) + 1 n from shacks").get().n;
    db.prepare("insert into shacks(id, shack_no, sponsor_id, status) values (?, ?, ?, 'painted')").run(require("node:crypto").randomUUID(), no, sp.id);
  });
  // 2026-12-03 (Luthando): the Blink wall is in Asazani (section B). Uses the same spelling as the other Asazani walls in admin.
  fixOnce("2026-12-03-blink-asazani", () => {
    const name = (db.prepare("select area from shacks where lower(area) like '%asazani%' group by area order by count(*) desc limit 1").get() || { area: "Asazani" }).area;
    db.prepare(`update shacks set area = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                where (area is null or trim(area) = '') and sponsor_id in (select id from sponsors where lower(trim(name)) = 'blink')`).run(name);
  });
  // 2026-12-04 (Luthando): Sandile is the owner of the Blink wall (42). Uses an existing owner called Sandile if an admin
  // already added one. Waits until the Blink wall exists; never replaces an owner an admin already set on that wall.
  if (db.prepare("select 1 from shacks where sponsor_id in (select id from sponsors where lower(trim(name)) = 'blink')").get())
    fixOnce("2026-12-04-blink-owner-sandile", () => {
      const wall = db.prepare("select id, owner_id from shacks where sponsor_id in (select id from sponsors where lower(trim(name)) = 'blink') order by shack_no limit 1").get();
      if (wall.owner_id) return;
      let o = db.prepare("select id from owners where lower(trim(full_name)) = 'sandile' and id not in (select owner_id from shacks where owner_id is not null)").get();
      if (!o) { o = { id: require("node:crypto").randomUUID() };
        db.prepare("insert into owners(id, full_name, joined_on) values (?, 'Sandile', '2026-12-04')").run(o.id); }
      db.prepare("update shacks set owner_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?").run(o.id, wall.id);
    });
  // 2026-12-03 (Luthando): the wall photos from the team's Drive folder, one per logo, shrunk and shipped in wall-photos/
  // (photos.json says which logo each is). Each goes to the first wall with that logo that has no public photo yet.
  // Remembered per photo, so one an admin removes or replaces never comes back; one whose logo isn't in the data yet waits.
  {
    const seedDir = path.join(__dirname, "..", "wall-photos");
    const photoDir = process.env.PHOTO_DIR || path.join(path.dirname(file), "photos");
    const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    let seeds = []; try { seeds = JSON.parse(fs.readFileSync(path.join(seedDir, "photos.json"), "utf8")); } catch {}
    const walls = seeds.length ? db.prepare(`select s.id, sp.name from shacks s join sponsors sp on sp.id = s.sponsor_id
        where s.status <> 'removed' and not exists (select 1 from wall_photos w where w.shack_id = s.id) order by s.shack_no`).all() : [];
    for (const seed of seeds) {
      const key = "wall-photo:" + seed.file, names = seed.names.map(norm);
      if (db.prepare("select 1 from data_fixes where key = ?").get(key)) continue;
      const i = walls.findIndex(w => names.includes(norm(w.name)));
      if (i < 0) continue;
      const wall = walls.splice(i, 1)[0], id = require("node:crypto").randomBytes(12).toString("base64url"), rel = `public/${id}.jpg`;
      try {
        fs.mkdirSync(path.join(photoDir, "public"), { recursive: true });
        fs.copyFileSync(path.join(seedDir, seed.file + ".jpg"), path.join(photoDir, rel));
        fs.copyFileSync(path.join(seedDir, seed.file + ".t.jpg"), path.join(photoDir, `public/${id}.t.jpg`));
      } catch (e) { console.error("Wall photo " + seed.file + " not added:", e.message); continue; }
      db.prepare("insert into wall_photos(shack_id, id, file, bytes) values (?,?,?,?)").run(wall.id, id, rel, fs.statSync(path.join(photoDir, rel)).size);
      db.prepare("insert into data_fixes(key) values (?)").run(key);
    }
    // 2026-12-08 (Luthando): a new photo of the Aqua & JAN3 wall (sunset). Swaps it in on a server that already shows the
    // old one, under a new id so phones don't keep the old picture from their cache. A new install gets it from the seed above.
    fixOnce("2026-12-08-aqua-photo", () => {
      const names = (seeds.find(x => x.file === "jan3") || { names: [] }).names.map(norm);
      const wall = db.prepare(`select s.id, sp.name, w.file from shacks s join sponsors sp on sp.id = s.sponsor_id
          join wall_photos w on w.shack_id = s.id where s.status <> 'removed' order by s.shack_no`).all().find(w => names.includes(norm(w.name)));
      if (!wall) return;
      const id = require("node:crypto").randomBytes(12).toString("base64url"), rel = `public/${id}.jpg`;
      try {
        fs.copyFileSync(path.join(seedDir, "jan3.jpg"), path.join(photoDir, rel));
        fs.copyFileSync(path.join(seedDir, "jan3.t.jpg"), path.join(photoDir, `public/${id}.t.jpg`));
      } catch (e) { console.error("Aqua photo not swapped:", e.message); return; }
      db.prepare("update wall_photos set id = ?, file = ?, bytes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where shack_id = ?")
        .run(id, rel, fs.statSync(path.join(photoDir, rel)).size, wall.id);
      for (const f of [wall.file, wall.file.replace(/\.jpg$/, ".t.jpg")]) if (f !== rel) try { fs.unlinkSync(path.join(photoDir, f)); } catch {}
    });
    // 2026-12-14 (Luthando, Jason): the Africa Bitcoin Conference logo is gone from wall 30. Nothing of ABC shows in public:
    // the wall becomes a blank wall with no logo, its old photo and any uploaded ABC logo picture are deleted, and the
    // shipped ABC photo is never seeded again.
    fixOnce("2026-12-14-abc-gone", () => {
      const abc = db.prepare("select id from sponsors where lower(trim(name)) in ('africa bitcoin conference', 'abc')").all().map(r => r.id);
      const walls = db.prepare(`select id from shacks where (shack_no = 30 and sponsor_id is null) or sponsor_id in
          (select id from sponsors where lower(trim(name)) in ('africa bitcoin conference', 'abc'))`).all();
      for (const w of walls) {
        db.prepare("update shacks set sponsor_id = null, status = 'free_wall', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') where id = ?").run(w.id);
        const ph = db.prepare("select file from wall_photos where shack_id = ?").get(w.id);
        if (ph) { db.prepare("delete from wall_photos where shack_id = ?").run(w.id);
          for (const f of [ph.file, ph.file.replace(/\.jpg$/, ".t.jpg")]) try { fs.unlinkSync(path.join(photoDir, f)); } catch {} }
      }
      for (const id of abc) {
        const lg = db.prepare("select file from sponsor_logos where sponsor_id = ?").get(id);
        if (lg) { db.prepare("delete from sponsor_logos where sponsor_id = ?").run(id); try { fs.unlinkSync(path.join(photoDir, lg.file)); } catch {} }
      }
      db.prepare("insert or ignore into data_fixes(key) values ('wall-photo:africa-bitcoin-conference')").run();
    });
  }
  // 2026-12-14 (Luthando): each family's payouts from before the app, from the attendance register tabs May-Nov 2026, so a paid
  // partner sees every payment to the family on its wall. By shack number (one owner per shack). Left out where the register
  // can't say which shack: the three Bitcoin Ekasi walls, Money Badger (two names) and Bitcoin Only / AirBTC (two names).
  // Waits until the walls have owners, so an empty install doesn't skip it.
  if (db.prepare("select count(*) n from shacks where owner_id is not null").get().n) fixOnce("2026-12-14-family-past-payouts", () => {
    const R = { "2026-05": [[30, "05-05"], [33, "05-05"], [27, "05-05"], [13, "05-05"], [38, "05-08"], [19, "05-08"], [18, "05-08"]],
                "2026-06": [[30, "06-30"], [33, "06-30"], [27, "06-30"], [37, "06-30"], [38, "06-30"], [19, "06-30"], [18, "06-30"], [26, "06-30"]],
                "2026-07": [[33, "07-30"], [27, "07-30"], [37, "07-29"], [1, "07-04"], [38, "07-30"], [12, "07-20"]],
                "2026-08": [[30, "08-27"], [33, "08-27"], [27, "08-27"], [1, "08-05"], [38, "08-05"]],
                "2026-09": [[30, "09-24"], [33, "09-24"], [9, "09-24"], [39, "09-01"], [26, "09-04"]],
                "2026-10": [[30, "10-22"], [33, "10-22"], [27, "10-27"], [9, "10-29"], [1, "10-09"], [39, "10-26"], [26, "10-22"]],
                "2026-11": [[40, "11-27"], [30, "11-25"], [33, "11-25"], [9, "11-26"], [1, "11-17"], [35, "11-25"]] };
    const ownerOf = db.prepare("select owner_id from shacks where shack_no = ? and status <> 'removed' and owner_id is not null");
    const ins = db.prepare("insert or ignore into family_past_payouts(id, owner_id, period, paid_on, amount_sats, weeks) values (?,?,?,?,28000,4)");
    for (const [period, rows] of Object.entries(R)) for (const [no, md] of rows) {
      const o = ownerOf.get(no);
      if (o) ins.run(require("node:crypto").randomUUID(), o.owner_id, period, "2026-" + md);
    }
  });
  // 2026-12-14 (Luthando): painting the Aqua & JAN3 wall (shack 1) cost 121,292 sats. Dated the day Aqua paid; change it in admin.
  const aquaWall = db.prepare("select s.id from shacks s join sponsors sp on sp.id = s.sponsor_id where s.shack_no = 1 and lower(sp.name) like 'aqua%'").get();
  if (aquaWall) fixOnce("2026-12-14-aqua-wall-cost", () => {
    const s = aquaWall;
    if (!db.prepare("select 1 from report_entries where shack_id = ? and amount_sats = 121292").get(s.id))
      db.prepare("insert into report_entries(id, entry_date, direction, category, what, amount_sats, shack_id) values (?, '2026-06-14', 'out', 'paint', 'Painting the Aqua & JAN3 wall (shack 1)', 121292, ?)")
        .run(require("node:crypto").randomUUID(), s.id);
  });
  // 2026-12-23: records brought back from phones after the server was lost keep a "restored" mark (server/restore.js).
  require("./restore").migrate(db);
  return db;
}

module.exports = { open };
