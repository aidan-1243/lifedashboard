-- Life's database, exactly as it is online (checked 2026-12-22). A new, empty copy = this one file.
-- Safe to re-run: it only adds what is missing.
-- Changing the database: add migrations/YYYY-MM-DD-what.sql AND make the same change here (the tests build their database from this file).

-- ---- Who uses the app, and settings ----
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT UNIQUE,              -- the Cloudflare Access sign-in email
  name TEXT,
  service_token TEXT UNIQUE       -- Access service token Client ID for this person's Shortcuts (optional)
);
CREATE TABLE IF NOT EXISTS settings ( -- all text. Person 1: plain keys; others: "u2:wrap_hour"
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS push_subs ( -- phones with notifications on
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device TEXT,
  created_at TEXT NOT NULL,
  last_ok_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);

-- ---- Tasks: almost everything in the app (see "Data model" in CLAUDE.md) ----
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0,       -- 1 = both people see it
  kind TEXT NOT NULL DEFAULT 'task',       -- task | habit | med | home | birthday | pdate | catchup | credit | meal | show
  title TEXT NOT NULL,
  details TEXT,                            -- JSON, per kind
  date TEXT,                               -- YYYY-MM-DD: the day, or where a repeating schedule starts
  time TEXT,                               -- HH:MM or NULL (no time)
  repeat TEXT NOT NULL DEFAULT 'never',
  custom TEXT,                             -- JSON for repeat = custom
  nag INTEGER NOT NULL DEFAULT 0,          -- 1 = keep reminding until done
  nag_mode TEXT NOT NULL DEFAULT 'hourly', -- hourly | daily | weekly
  nag_time TEXT,
  nag_dow INTEGER,
  remind_to INTEGER,                       -- user id, 0 = both, NULL = owner
  snooze_until TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,     -- 1 = deleted
  legacy_ref TEXT UNIQUE,                  -- the unique outside id: bday:12, meal:2026-12-22, x:wayfare:...
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_user ON tasks(user_id, kind, archived);
CREATE TABLE IF NOT EXISTS task_log (      -- one row per done or skipped occurrence
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  occ TEXT NOT NULL,                       -- which occurrence: YYYY-MM-DD, or "YYYY-MM-DD HH:MM" if it has times
  status TEXT NOT NULL DEFAULT 'done',     -- done | partial | skipped
  amount REAL,
  at TEXT NOT NULL,
  by_user INTEGER,
  how TEXT,                                -- talks: call | text | saw
  who TEXT,                                -- talks: who reached out
  UNIQUE (task_id, occ)
);
-- Reminders already sent, so they don't repeat too soon
CREATE TABLE IF NOT EXISTS task_nags (key TEXT PRIMARY KEY, last_at TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS home_nags (key TEXT PRIMARY KEY, last_at TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1);

-- ---- People ----
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  birthday TEXT,                           -- YYYY-MM-DD or --MM-DD (year unknown)
  phone TEXT,
  email TEXT,
  notes TEXT,
  checkin_days INTEGER,                    -- NULL = not tracked for catch-ups
  last_contact_at TEXT,
  last_contact_how TEXT,
  external_id TEXT UNIQUE,                 -- vCard UID
  bday_remind INTEGER NOT NULL DEFAULT 0,  -- 1 = nag hourly on their birthday until done
  bday_notify INTEGER NOT NULL DEFAULT 1,  -- 0 = keep the date, but not on Today or in the briefing
  circle TEXT,                             -- family | close | friends | NULL
  user_id INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS person_dates (  -- anniversaries and other important dates
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  date TEXT NOT NULL,                      -- YYYY-MM-DD or --MM-DD
  remind INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, label, date)
);
CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL,
  idea TEXT NOT NULL,
  link TEXT,
  status TEXT NOT NULL DEFAULT 'idea',     -- idea | bought | given
  created_at TEXT NOT NULL
);

-- ---- Calendar, trips, documents ----
CREATE TABLE IF NOT EXISTS events (        -- wiped and re-sent by each calendar sync
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  travel_min INTEGER,                      -- not used any more
  user_id INTEGER NOT NULL DEFAULT 1,
  calendar TEXT,
  shared INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_user ON events(user_id, start_at);
CREATE TABLE IF NOT EXISTS event_prefs (   -- your choices for calendar events
  key TEXT PRIMARY KEY,                    -- "one:<title>|<start>" or "all:<lowercased title>"; person 2: "u2|..."
  hidden INTEGER,                          -- 1 hide, 0 show (overrides the "hide birthday events" setting)
  leave INTEGER,                           -- not used any more
  travel_min INTEGER,                      -- not used any more
  note TEXT,
  label TEXT
);
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,                -- YYYY-MM-DD
  end_date TEXT,
  link TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS documents (     -- passport etc.; each keeps a linked renewal task (x:doc:<id>)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  expires_on TEXT NOT NULL,                -- YYYY-MM-DD
  remind_months INTEGER NOT NULL DEFAULT 9,
  notes TEXT,
  user_id INTEGER NOT NULL DEFAULT 1
);

-- ---- Rewards (shared by the household) ----
CREATE TABLE IF NOT EXISTS rw_cards (
  id TEXT PRIMARY KEY,
  owner INTEGER NOT NULL,                  -- user id whose card it is
  data TEXT NOT NULL,                      -- JSON: name, issuer, fee, renews, currency, benefits, certs, ...
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS rw_logs (       -- each use of a credit
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  benefit_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  period TEXT,                             -- "2026-11", "2026-Q4", "2026-H2", "2026"
  kind TEXT NOT NULL DEFAULT 'use',        -- use | ytd | bonus
  amount REAL NOT NULL,
  date TEXT,
  note TEXT,
  extra TEXT,                              -- JSON (points, cash, cpp for bonuses)
  by_user INTEGER,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rw_logs_card ON rw_logs(card_id, year);
CREATE TABLE IF NOT EXISTS rw_points (     -- balances per person (JSON by program)
  user_id INTEGER PRIMARY KEY,
  balances TEXT NOT NULL DEFAULT '{}',
  updated TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS rw_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- ---- Not used any more, but still in the live database ----
CREATE TABLE IF NOT EXISTS contact_log (   -- old talks, kept as a backup (talks are in task_log now)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL,
  how TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_failures ( -- wrong passwords, from before Cloudflare Access was the sign-in
  ip TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_failures_ip ON auth_failures(ip, at);

-- ---- What a new copy starts with ----
INSERT OR IGNORE INTO users (id, email, name) VALUES (1, 'aidan.mccoy6@gmail.com', 'Aidan');
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('quiet_start', '22'),
  ('quiet_end', '7'),
  ('briefing_hour', '7'),
  ('last_briefing', ''),
  ('events_synced_at', '');
