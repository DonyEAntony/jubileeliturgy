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
if (!hasColumn('volunteers', 'age')) db.exec('ALTER TABLE volunteers ADD COLUMN age INTEGER');
if (!hasColumn('volunteers', 'last_login')) db.exec('ALTER TABLE volunteers ADD COLUMN last_login TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_volunteers_email ON volunteers(email)');
// Sign-up options: several roles can share one option (e.g. Thurifer + Mitre bearer -> "Altar server – Roman Rite").
if (!hasColumn('slots', 'signup_as')) db.exec('ALTER TABLE slots ADD COLUMN signup_as TEXT');
if (!hasColumn('slots', 'handled_by')) db.exec('ALTER TABLE slots ADD COLUMN handled_by TEXT');
const hadEvents = db.prepare('SELECT COUNT(*) AS n FROM events').get().n > 0;

// Departed Jesus Youth members to be remembered at Mass. A coordinator assigns each name to a celebration.
db.exec(`
CREATE TABLE IF NOT EXISTS memorials (
  id INTEGER PRIMARY KEY,
  volunteer_id INTEGER REFERENCES volunteers(id) ON DELETE SET NULL,  -- who submitted it
  name TEXT NOT NULL,
  date_of_death TEXT NOT NULL,          -- YYYY-MM-DD
  community TEXT,
  involvement TEXT NOT NULL,
  biography TEXT NOT NULL,
  relationship TEXT,
  submitter_name TEXT,
  submitter_email TEXT,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_memorials_event ON memorials(event_id);
`);

// ---- Seed on first run ----
const eventCount = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
if (eventCount === 0) {
  const insEvent = db.prepare(`INSERT INTO events
    (slug,title,subtitle,event_date,start_time,location,rite,liturgical_day,color,celebrant,homilist,readings,adoration,notes,plan_url,sort)
    VALUES (@slug,@title,@subtitle,@event_date,@start_time,@location,@rite,@liturgical_day,@color,@celebrant,@homilist,@readings,@adoration,@notes,@plan_url,@sort)`);
  const insSlot = db.prepare(`INSERT INTO slots (event_id,role,description,needed,open_signup,sort,pool,signup_as,handled_by)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    seed.events.forEach((e, i) => {
      const { slots, ...ev } = e;
      const info = insEvent.run({ subtitle: null, adoration: null, notes: null, plan_url: null, ...ev, sort: i });
      slots.forEach((s, j) => insSlot.run(info.lastInsertRowid, s.role, s.description || null, s.needed, 1, j,
        s.pool || 'general', s.pool === 'external' ? null : (s.signup_as || s.role), s.handled_by || null));
    });
  })();
}

// ---- Data migration v2: rite-specific sign-up options, MC roles, ushers/choir handled by other teams ----
const getSetting = k => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
if (!hadEvents) setSetting('schema_version', 2); // fresh database: seeded in the new shape already
if (Number(getSetting('schema_version') || 1) < 2) {
  db.transaction(() => {
    const R = 'Roman Rite', Q = 'Holy Qurbana';
    const events = db.prepare('SELECT id, rite FROM events').all();
    const upd = db.prepare('UPDATE slots SET role = ?, pool = ?, signup_as = ?, handled_by = ? WHERE id = ?');
    const ins = db.prepare('INSERT INTO slots (event_id, role, description, needed, open_signup, sort, pool, signup_as) VALUES (?,?,?,?,1,?,?,?)');
    for (const ev of events) {
      const q = ev.rite === 'Syro-Malabar';
      const slots = db.prepare('SELECT * FROM slots WHERE event_id = ? ORDER BY sort, id').all(ev.id);
      const minSort = slots.length ? Math.min(...slots.map(s => s.sort)) : 0;
      for (const sl of slots) {
        const r = sl.role.toLowerCase();
        let role = sl.role, pool = sl.pool || 'general', as = sl.signup_as || sl.role, by = null;
        if (/usher|hospitality/.test(r)) { pool = 'external'; as = null; by = 'General volunteers pool'; }
        else if (/choir|musician/.test(r)) { pool = 'external'; as = null; by = 'Music ministry'; }
        else if (/lector|reader/.test(r)) { pool = 'lector'; as = `Lector – ${q ? Q : R}`; if (q) role = 'Lector (Qurbana)'; }
        else if (/altar server|madbaha|thurifer|mitre|crosier/.test(r)) { pool = 'general'; as = `Altar server – ${q ? Q : R}`; if (q && /altar server|madbaha/.test(r)) role = 'Altar server (Qurbana)'; if (q && /thurifer/.test(r)) role = 'Thurifer (Qurbana)'; }
        else if (/master of ceremonies|^mc$/.test(r)) { pool = 'general'; as = `Master of Ceremonies – ${q ? Q : R}`; }
        upd.run(role, pool, as, by, sl.id);
      }
      const has = re => slots.some(sl => re.test(sl.role.toLowerCase()));
      if (!has(/master of ceremonies|^mc$/))
        ins.run(ev.id, q ? 'Master of Ceremonies (Qurbana)' : 'Master of Ceremonies', 'Coordinates ministers and the sanctuary. Experienced MCs only.', 1, minSort - 1, 'general', `Master of Ceremonies – ${q ? Q : R}`);
      if (q && !has(/thurifer/))
        ins.run(ev.id, 'Thurifer (Qurbana)', 'Experienced Qurbana servers only.', 1,
          (slots.find(sl => /altar server|madbaha/i.test(sl.role)) || { sort: Math.max(...slots.map(x => x.sort), 0) }).sort, 'general', `Altar server – ${Q}`);
    }
    // Volunteers: map old ministry names to the new sign-up options.
    const map = {
      'altar server': `Altar server – ${R}`, 'thurifer': `Altar server – ${R}`, 'mitre bearer': `Altar server – ${R}`, 'crosier bearer': `Altar server – ${R}`,
      'altar server (madbaha)': `Altar server – ${Q}`, 'altar server (qurbana)': `Altar server – ${Q}`,
    };
    const drop = new Set(['usher / hospitality', 'choir / musician']);
    for (const v of db.prepare('SELECT id, lector, interests FROM volunteers').all()) {
      let list = []; try { list = JSON.parse(v.interests || '[]'); } catch (_) {}
      const out = new Set();
      for (const i of list) { const k = String(i).toLowerCase(); if (drop.has(k) || k === 'lector') continue; out.add(map[k] || i); }
      // Lectors from before the split could read at either rite; coordinators can narrow this down.
      if (v.lector) { out.add(`Lector – ${R}`); out.add(`Lector – ${Q}`); }
      db.prepare('UPDATE volunteers SET interests = ? WHERE id = ?').run(JSON.stringify([...out]), v.id);
    }
    setSetting('schema_version', 2);
  })();
  console.log('Migrated data to schema v2 (rite-specific sign-up options).');
}
db.exec("UPDATE slots SET signup_as = role WHERE signup_as IS NULL AND pool != 'external'");

// ---- Clergy roster and clergy assignments (coordinators manage both; clergy have no login) ----
db.exec(`
CREATE TABLE IF NOT EXISTS clergy (
  id INTEGER PRIMARY KEY,
  title TEXT,                               -- e.g. Bishop, Fr., Deacon, Mar
  name TEXT NOT NULL,
  rank TEXT NOT NULL CHECK (rank IN ('bishop','priest','deacon')),
  rite TEXT,                                -- Roman, Syro-Malabar, ...
  diocese TEXT,                             -- diocese / eparchy / order
  phone TEXT,
  email TEXT,
  languages TEXT,
  arrival TEXT,
  departure TEXT,
  suitability INTEGER NOT NULL DEFAULT 0,   -- letter of suitability / celebret received
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS clergy_assignments (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  clergy_id INTEGER NOT NULL REFERENCES clergy(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','declined')),  -- pending = invited
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, clergy_id, role)
);
CREATE INDEX IF NOT EXISTS idx_clergy_asg_event ON clergy_assignments(event_id);
CREATE INDEX IF NOT EXISTS idx_clergy_asg_clergy ON clergy_assignments(clergy_id);
`);
// Load the clergy named in the master plan once, with their current assignments marked "invited".
if (!getSetting('clergy_seeded')) {
  db.transaction(() => {
    if (db.prepare('SELECT COUNT(*) AS n FROM clergy').get().n === 0) {
      const ids = {};
      const insC = db.prepare('INSERT INTO clergy (title, name, rank, rite, diocese, notes) VALUES (?,?,?,?,?,?)');
      for (const c of seed.clergy) ids[c.key] = Number(insC.run(c.title, c.name, c.rank, c.rite || null, c.diocese || null, c.notes || null).lastInsertRowid);
      const insA = db.prepare("INSERT OR IGNORE INTO clergy_assignments (event_id, clergy_id, role, status, note) VALUES (?,?,?, 'pending', ?)");
      for (const a of seed.clergyAssignments) {
        const ev = db.prepare('SELECT id FROM events WHERE slug = ?').get(a.event);
        if (ev && ids[a.clergy]) insA.run(ev.id, ids[a.clergy], a.role, a.note || null);
      }
    }
    setSetting('clergy_seeded', 1);
  })();
}

// ---- Eucharistic Adoration & Benediction becomes its own celebration (not part of a Mass) ----
// Moves Adoration roles (with their volunteers) and Adoration clergy assignments off each Mass onto a new
// Adoration celebration the same day, and clears the Mass's Adoration text. Runs once.
if (!getSetting('adoration_split')) {
  db.transaction(() => {
    const masses = db.prepare("SELECT * FROM events WHERE rite != 'Adoration' ORDER BY event_date, sort").all();
    const maxSort = () => db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM events').get().m;
    for (const m of masses) {
      const adSlots = db.prepare("SELECT * FROM slots WHERE event_id = ? AND (lower(role) LIKE '%adoration%' OR lower(COALESCE(signup_as,'')) LIKE '%adoration%')").all(m.id);
      const adClergy = db.prepare("SELECT * FROM clergy_assignments WHERE event_id = ? AND role IN ('Adoration lead', 'Exposition / Benediction')").all(m.id);
      const mentions = /adoration/i.test(m.adoration || '') || /adoration/i.test(m.subtitle || '');
      if (!adSlots.length && !adClergy.length && !mentions) continue;
      let slug = m.event_date.slice(5).replace('-', '') + '-adoration';
      const named = { '2026-12-30': 'dec-30-adoration', '2026-12-31': 'dec-31-adoration', '2027-01-01': 'jan-1-adoration' }[m.event_date];
      if (named) slug = named;
      let ad = db.prepare('SELECT * FROM events WHERE slug = ?').get(slug);
      if (!ad) {
        const subtitle = /anointing/i.test(m.subtitle || '') ? 'With anointing prayer and call to action (details TBD)' : null;
        const notes = (m.adoration || '').replace(/\s*·\s*Time and place TBD\s*$/i, '').replace(/^Leads:/, 'Adoration leads:').replace(/\s·\s/g, '. ') || null;
        const id = db.prepare(`INSERT INTO events (slug, title, subtitle, event_date, start_time, location, rite, color, notes, sort, published)
          VALUES (?, 'Eucharistic Adoration & Benediction', ?, ?, 'TBD', ?, 'Adoration', 'White', ?, ?, ?)`)
          .run(slug, subtitle, m.event_date, m.location, notes ? notes + (notes.endsWith('.') ? '' : '.') : null, m.sort + 0.5, m.published).lastInsertRowid;
        ad = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
      }
      // Move Adoration roles (their sign-ups move with them) and Adoration clergy.
      for (const sl of adSlots) db.prepare('UPDATE slots SET event_id = ? WHERE id = ?').run(ad.id, sl.id);
      for (const a of adClergy) db.prepare('UPDATE OR IGNORE clergy_assignments SET event_id = ? WHERE id = ?').run(ad.id, a.id);
      db.prepare('DELETE FROM clergy_assignments WHERE event_id = ? AND role IN (\'Adoration lead\', \'Exposition / Benediction\')').run(m.id); // duplicates left behind
      // Benediction servers and a sacristan, if the new celebration doesn't have them yet.
      const has = re => db.prepare('SELECT role FROM slots WHERE event_id = ?').all(ad.id).some(x => re.test(x.role));
      const ins = db.prepare('INSERT INTO slots (event_id, role, description, needed, open_signup, sort, pool, signup_as) VALUES (?,?,?,?,1,?,?,?)');
      if (!has(/sacristan/i)) ins.run(ad.id, 'Sacristan', 'Prepares the monstrance, humeral veil, candles and incense.', 1, 101, 'general', 'Sacristan');
      // Clear Adoration from the Mass.
      db.prepare('UPDATE events SET adoration = NULL, subtitle = CASE WHEN subtitle LIKE \'%doration%\' THEN NULL ELSE subtitle END WHERE id = ?').run(m.id);
    }
    setSetting('adoration_split', 1);
  })();
}

// Roles handled by separate teams (not signed up for or assigned on this site). Runs once; a coordinator
// can turn any of them back into a sign-up role under Edit role.
if (!getSetting('external_teams_2')) {
  const teams = [
    [/sound|\bav\b|audio/i, 'On-site logistics & AV team'],
    [/creativity|decor/i, 'Creativity / Decor team'],
    [/psalmist|cantor/i, 'Music ministry'],
    [/master of ceremonies|^mc\b/i, 'Clergy & episcopal ceremonies team'],
  ];
  db.transaction(() => {
    for (const sl of db.prepare("SELECT id, role FROM slots WHERE pool != 'external'").all()) {
      const t = teams.find(([re]) => re.test(sl.role));
      if (t) db.prepare("UPDATE slots SET pool = 'external', signup_as = NULL, handled_by = ? WHERE id = ?").run(t[1], sl.id);
    }
    setSetting('external_teams_2', 1);
  })();
}

// Adoration: servers for Benediction are signed up for (as Roman Rite altar servers); the prayer team and
// music are handled by other teams. Restores the server role where an earlier version removed it.
if (!getSetting('adoration_roles_2')) {
  db.transaction(() => {
    for (const ev of db.prepare("SELECT id FROM events WHERE rite = 'Adoration'").all()) {
      if (!db.prepare("SELECT 1 FROM slots WHERE event_id = ? AND role = 'Altar server (Benediction)'").get(ev.id))
        db.prepare(`INSERT INTO slots (event_id, role, description, needed, open_signup, sort, pool, signup_as)
          VALUES (?, 'Altar server (Benediction)', 'Candles and thurible for exposition and Benediction.', 2, 1, 50, 'general', 'Altar server – Roman Rite')`).run(ev.id);
      db.prepare("UPDATE slots SET pool = 'external', signup_as = NULL, handled_by = 'Adoration & Confessions team' WHERE event_id = ? AND role = 'Adoration prayer team'").run(ev.id);
      db.prepare("UPDATE slots SET pool = 'external', signup_as = NULL, handled_by = 'Music ministry' WHERE event_id = ? AND role = 'Adoration music'").run(ev.id);
    }
    setSetting('adoration_roles_2', 1);
  })();
}

// All liturgies are in Spilman Auditorium. Update celebrations still showing the old placeholder only.
if (!getSetting('location_spilman')) {
  db.prepare("UPDATE events SET location = ? WHERE location = ? OR location IS NULL OR location = ''").run(seed.LOCATION, seed.OLD_LOCATION);
  setSetting('location_spilman', 1);
}

if (!hasColumn('memorials', 'submitter_phone')) db.exec('ALTER TABLE memorials ADD COLUMN submitter_phone TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS memorial_photos (
  id INTEGER PRIMARY KEY,
  memorial_id INTEGER NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,              -- random name in the photo folder next to the database
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_memorial_photos_m ON memorial_photos(memorial_id);`);
// Readings split into First Reading / Responsorial Psalm / Second Reading / Gospel, plus the Lectionary number.
// The old free-text `readings` column stays as "Notes on the readings".
for (const c of ['reading1', 'psalm', 'reading2', 'gospel', 'lectionary']) if (!hasColumn('events', c)) db.exec(`ALTER TABLE events ADD COLUMN ${c} TEXT`);
// Per-Mass formulary: proper of the day, or a Mass for Various Needs and Occasions / Votive Mass.
if (!hasColumn('events', 'formulary')) db.exec('ALTER TABLE events ADD COLUMN formulary TEXT');
if (!hasColumn('events', 'formulary_status')) db.exec('ALTER TABLE events ADD COLUMN formulary_status TEXT');
if (!hasColumn('events', 'formulary_note')) db.exec('ALTER TABLE events ADD COLUMN formulary_note TEXT');
// Day 0 and Day 1 proposals from the liturgy coordinator (only where nothing was chosen yet).
if (!getSetting('formulary_seed')) {
  db.transaction(() => {
    for (const f of seed.formularyProposals) {
      const r = db.prepare("UPDATE events SET formulary = ?, formulary_status = ?, formulary_note = ? WHERE slug = ? AND (formulary IS NULL OR formulary = '')")
        .run(f.formulary, f.status, f.note, f.slug);
      if (r.changes) db.prepare('UPDATE events SET notes = NULL WHERE slug = ? AND notes = ?').run(f.slug, 'Proper texts of the day unless otherwise approved.');
    }
    setSetting('formulary_seed', 1);
  })();
}

// One-time: move existing readings text into the new fields.
if (!getSetting('readings_split')) {
  db.transaction(() => {
    // "A · B · C (Lectionary N)" or "A · B · C · D (Lectionary N)" at the start of the text.
    const parse = text => {
      const m = /^([^\n]+?)\s*\(Lectionary ([^)]+)\)/.exec(text || '');
      if (!m) return null;
      const parts = m[1].split(' · ').map(x => x.trim());
      if (parts.length < 3 || parts.length > 4) return null;
      const [reading1, psalm] = parts;
      return { reading1, psalm, reading2: parts.length === 4 ? parts[2] : null, gospel: parts[parts.length - 1], lectionary: m[2].trim(),
        proper: m[0].trim(), rest: text.slice(m[0].length).replace(/^[\s,;.]+/, '').trim().replace(/^./, c => c.toUpperCase()) };
    };
    // Readings already chosen for the proposed Masses for Various Needs and Occasions.
    const chosen = {
      'dec-29-opening-mass': { reading1: 'Isaiah 63:7–9 (943, option 3)', psalm: 'Psalm 145:2–3, 4–5, 6–7, 8–9, 10–11 (945, option 4)', reading2: null, gospel: null, lectionary: '943–947' },
      'dec-30-mass': { reading1: 'Romans 12:3–13 (953, option 1)', psalm: 'Psalm 100:2, 3, 4, 5 (954, option 2)', reading2: null, gospel: 'John 15:12–17 (956, option 2)', lectionary: '953–956' },
    };
    const set = db.prepare('UPDATE events SET reading1=@reading1, psalm=@psalm, reading2=@reading2, gospel=@gospel, lectionary=@lectionary, readings=@readings WHERE id=@id');
    for (const ev of db.prepare("SELECT * FROM events WHERE readings IS NOT NULL AND readings <> ''").all()) {
      if (ev.reading1 || ev.psalm || ev.reading2 || ev.gospel) continue;
      const p = parse(ev.readings);
      if (!p) continue; // free text (e.g. "To be provided by the Syro-Malabar clergy") stays as notes
      const pick = ev.formulary && chosen[ev.slug];
      if (pick) {
        const notes = [`If the Mass of the day is used instead: ${p.proper}`, p.rest].filter(Boolean).join('\n\n');
        set.run({ ...pick, readings: notes, id: ev.id });
      } else {
        set.run({ reading1: p.reading1, psalm: p.psalm, reading2: p.reading2, gospel: p.gospel, lectionary: p.lectionary, readings: p.rest || null, id: ev.id });
      }
    }
    // The seeded formulary notes said the proper readings were listed meanwhile; no longer true.
    db.prepare("UPDATE events SET formulary_note = ? WHERE slug = 'dec-29-opening-mass' AND formulary_note = ?")
      .run('Thanksgiving for 25 years of Jesus Youth. Readings proposed from Lectionary 943–947.', 'Thanksgiving for 25 years of Jesus Youth. Readings to be chosen from Lectionary 943–947; the proper readings of the day are listed until then.');
    db.prepare("UPDATE events SET formulary_note = ? WHERE slug = 'dec-30-mass' AND formulary_note = ?")
      .run('Readings proposed from Lectionary 953–956.', 'Readings to be chosen from Lectionary 953–956; the proper readings of the day are listed until then.');
    setSetting('readings_split', 1);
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
