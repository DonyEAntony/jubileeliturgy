'use strict';
const path = require('path');
const fs = require('fs');
// Node's built-in SQLite (Node 22.13+). No native add-on to compile, so it runs on any host
// that can run Node itself (Hostinger's shared servers can't load better-sqlite3's prebuilt binary).
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const seed = require('./seed');

// Keep the database OUTSIDE the deployed app folder in production so redeploys don't wipe it.
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'liturgy.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Small helpers matching the better-sqlite3 API the rest of the app uses.
db.transaction = (fn) => (...args) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(...args); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
};
db.backupTo = (file) => db.prepare('VACUUM INTO ?').run(file);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'coordinator' CHECK (role IN ('admin','coordinator')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  subtitle TEXT,
  event_date TEXT NOT NULL,          -- YYYY-MM-DD
  start_time TEXT,                   -- free text, e.g. "10:00 AM" or "TBD"
  location TEXT,
  rite TEXT NOT NULL DEFAULT 'Roman',
  liturgical_day TEXT,
  color TEXT,
  celebrant TEXT,
  homilist TEXT,
  concelebrants TEXT,
  deacons TEXT,
  mc TEXT,
  readings TEXT,
  rehearsal TEXT,
  adoration TEXT,
  notes TEXT,
  plan_url TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS slots (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  description TEXT,
  needed INTEGER NOT NULL DEFAULT 1 CHECK (needed >= 0),
  open_signup INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS volunteers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  phone TEXT,
  community TEXT,
  state TEXT,
  arrival TEXT,
  departure TEXT,
  rite TEXT,
  languages TEXT,
  experience TEXT,
  willing_to_lead INTEGER NOT NULL DEFAULT 0,
  accessibility TEXT,
  notes TEXT,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY,
  slot_id INTEGER NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  volunteer_id INTEGER NOT NULL REFERENCES volunteers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','declined')),
  coordinator_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (slot_id, volunteer_id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_slots_event ON slots(event_id);
CREATE INDEX IF NOT EXISTS idx_signups_slot ON signups(slot_id);
CREATE INDEX IF NOT EXISTS idx_signups_vol ON signups(volunteer_id);
`);

// ---- Migrations (safe to run on every start) ----
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
const LECTOR_ROLE = /lector|reader/i;
if (!hasColumn('slots', 'pool')) {
  // 'lector' roles are filled from the lector sign-up; everything else from the common sign-up.
  db.exec("ALTER TABLE slots ADD COLUMN pool TEXT NOT NULL DEFAULT 'general'");
  db.exec("UPDATE slots SET pool = 'lector' WHERE lower(role) LIKE '%lector%' OR lower(role) LIKE '%reader%'");
}
if (!hasColumn('volunteers', 'kind')) db.exec("ALTER TABLE volunteers ADD COLUMN kind TEXT NOT NULL DEFAULT 'general'");
if (!hasColumn('volunteers', 'interests')) db.exec("ALTER TABLE volunteers ADD COLUMN interests TEXT NOT NULL DEFAULT '[]'");     // JSON array of role names
if (!hasColumn('volunteers', 'availability')) db.exec("ALTER TABLE volunteers ADD COLUMN availability TEXT NOT NULL DEFAULT '[]'"); // JSON array of event ids
// Volunteer accounts: one row per person, who can be in the lector pool and/or the common pool.
if (!hasColumn('volunteers', 'lector')) {
  db.exec('ALTER TABLE volunteers ADD COLUMN lector INTEGER NOT NULL DEFAULT 0');
  db.exec("UPDATE volunteers SET lector = 1, interests = '[]' WHERE kind = 'lector'"); // older versions stored lectors with interests ['Lector']
}
if (!hasColumn('volunteers', 'password_hash')) db.exec('ALTER TABLE volunteers ADD COLUMN password_hash TEXT');
if (!hasColumn('volunteers', 'last_login')) db.exec('ALTER TABLE volunteers ADD COLUMN last_login TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_volunteers_email ON volunteers(email)');

// ---- Seed on first run ----
const eventCount = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
if (eventCount === 0) {
  const insEvent = db.prepare(`INSERT INTO events
    (slug,title,subtitle,event_date,start_time,location,rite,liturgical_day,color,celebrant,homilist,readings,adoration,notes,plan_url,sort)
    VALUES (@slug,@title,@subtitle,@event_date,@start_time,@location,@rite,@liturgical_day,@color,@celebrant,@homilist,@readings,@adoration,@notes,@plan_url,@sort)`);
  const insSlot = db.prepare(`INSERT INTO slots (event_id,role,description,needed,open_signup,sort,pool)
    VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => {
    seed.events.forEach((e, i) => {
      const { slots, ...ev } = e;
      const info = insEvent.run({ subtitle: null, adoration: null, notes: null, plan_url: null, ...ev, sort: i });
      slots.forEach((s, j) => insSlot.run(info.lastInsertRowid, s.role, s.description || null, s.needed, s.open === false ? 0 : 1, j, LECTOR_ROLE.test(s.role) ? 'lector' : 'general'));
    });
  })();
}

const setDefault = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
for (const [k, v] of Object.entries(seed.settings)) setDefault.run(k, v);

// Create the first admin from environment variables if no users exist.
const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (userCount === 0) {
  const email = process.env.ADMIN_EMAIL;
  const pass = process.env.ADMIN_PASSWORD;
  if (email && pass) {
    db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)')
      .run(process.env.ADMIN_NAME || 'Administrator', email, bcrypt.hashSync(pass, 12), 'admin');
    console.log(`Created admin user ${email}`);
  } else {
    console.warn('No users exist. Set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin.');
  }
}

module.exports = db;
module.exports.DB_PATH = DB_PATH;
