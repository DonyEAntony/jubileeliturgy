'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const SqliteStore = require('./session-store')(session);
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const db = require('./db');

const app = express();
const PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;

if (PROD && !process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET must be set in production.');
  process.exit(1);
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
    },
  },
}));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: PROD ? '7d' : 0 }));

app.use(session({
  store: new SqliteStore(db),
  secret: process.env.SESSION_SECRET || 'dev-only-secret',
  resave: false,
  saveUninitialized: false,
  name: 'jl.sid',
  cookie: { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 1000 * 60 * 60 * 12 },
}));

// ---------- Auth ----------
passport.use(new LocalStrategy({ usernameField: 'email' }, (email, password, done) => {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim());
  if (!user || !bcrypt.compareSync(password, user.password_hash)) return done(null, false);
  return done(null, user);
}));
passport.serializeUser((u, done) => done(null, u.id));
passport.deserializeUser((id, done) => done(null, db.prepare('SELECT id,name,email,role FROM users WHERE id = ?').get(id) || false));
app.use(passport.initialize());
app.use(passport.session());

// ---------- Helpers: settings, flash, CSRF ----------
const getSettings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));

app.use((req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.user = req.user || null;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  res.locals.settings = getSettings();
  res.locals.path = req.path;
  res.locals.fmtDate = fmtDate;
  res.locals.fmtShort = fmtShort;
  res.locals.textBlock = textBlock;
  next();
});

app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const sent = req.body && req.body._csrf;
  if (!sent || sent.length !== req.session.csrf.length ||
      !crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf))) {
    return res.status(403).render('error', { title: 'Session expired', message: 'Your form expired. Please go back, reload the page and try again.' });
  }
  next();
});

const flash = (req, type, msg) => { req.session.flash = { type, msg }; };
const requireAuth = (req, res, next) => req.user ? next() : res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
const requireAdmin = (req, res, next) => (req.user && req.user.role === 'admin') ? next()
  : res.status(403).render('error', { title: 'Admins only', message: 'Only an administrator can do that.' });

function fmtDate(iso) {
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}
function fmtShort(iso) {
  const d = new Date(iso + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Plain text -> safe HTML: blank lines make paragraphs, lines starting "- " make bullet lists.
function textBlock(s) {
  return String(s || '').split(/\n\s*\n/).map(block => {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length && lines.every(l => l.startsWith('- '))) return '<ul>' + lines.map(l => `<li>${esc(l.slice(2))}</li>`).join('') + '</ul>';
    return lines.length ? `<p>${lines.map(esc).join('<br>')}</p>` : '';
  }).join('');
}
const clean = (v, max = 500) => (v == null ? '' : String(v).trim().slice(0, max));
const toInt = (v, def = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : def; };

// ---------- Queries ----------
const q = {
  events: db.prepare('SELECT * FROM events ORDER BY event_date, sort'),
  publishedEvents: db.prepare('SELECT * FROM events WHERE published = 1 ORDER BY event_date, sort'),
  eventBySlug: db.prepare('SELECT * FROM events WHERE slug = ?'),
  eventById: db.prepare('SELECT * FROM events WHERE id = ?'),
  slotStats: db.prepare(`
    SELECT s.*,
      COALESCE(SUM(g.status = 'confirmed'), 0) AS confirmed,
      COALESCE(SUM(g.status = 'pending'), 0) AS pending
    FROM slots s LEFT JOIN signups g ON g.slot_id = s.id
    WHERE s.event_id = ? GROUP BY s.id ORDER BY s.sort, s.id`),
  slotSignups: db.prepare(`
    SELECT g.*, v.name, v.email, v.phone, v.community, v.state, v.experience, v.languages, v.willing_to_lead
    FROM signups g JOIN volunteers v ON v.id = g.volunteer_id
    WHERE g.slot_id = ? ORDER BY CASE g.status WHEN 'confirmed' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, g.created_at`),
  takenForSlot: db.prepare(`SELECT COUNT(*) AS n FROM signups WHERE slot_id = ? AND status IN ('pending','confirmed')`),
  slot: db.prepare('SELECT s.*, e.published FROM slots s JOIN events e ON e.id = s.event_id WHERE s.id = ?'),
};

function withStats(ev) {
  const slots = q.slotStats.all(ev.id).map(s => ({ ...s, taken: s.confirmed + s.pending, open: Math.max(0, s.needed - s.confirmed - s.pending) }));
  const totals = slots.reduce((t, s) => ({ needed: t.needed + s.needed, confirmed: t.confirmed + s.confirmed, pending: t.pending + s.pending, open: t.open + s.open }), { needed: 0, confirmed: 0, pending: 0, open: 0 });
  return { ...ev, slots, totals };
}

// ---------- Public pages ----------
app.get('/', (req, res) => {
  const events = q.publishedEvents.all().map(withStats);
  res.render('home', { title: null, events });
});

app.get('/events/:slug', (req, res) => {
  const ev = q.eventBySlug.get(req.params.slug);
  if (!ev || (!ev.published && !req.user)) return res.status(404).render('error', { title: 'Not found', message: 'That celebration could not be found.' });
  res.render('event', { title: ev.title, ev: withStats(ev) });
});

app.get('/resources', (req, res) => res.render('resources', { title: 'Resources' }));

const signupLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

// Two sign-up pools. Nobody picks a Mass: volunteers give ministries + availability, coordinators assign.
const KINDS = {
  general: { path: '/signup', title: 'Sign up to serve', pool: 'general' },
  lector: { path: '/lectors', title: 'Sign up as a lector', pool: 'lector' },
};
const parseList = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; } };
// Ministries offered on the common form: every common-pool role on a published celebration, in first-seen order.
function ministryOptions() {
  const rows = db.prepare(`SELECT s.role, s.description FROM slots s JOIN events e ON e.id = s.event_id
    WHERE e.published = 1 AND s.pool = 'general' ORDER BY e.event_date, e.sort, s.sort, s.id`).all();
  const seen = new Map();
  for (const r of rows) if (!seen.has(r.role)) seen.set(r.role, { role: r.role, description: r.description });
  return [...seen.values()];
}
function renderSignup(res, kind, extra = {}, status = 200) {
  const k = KINDS[kind];
  res.status(status).render('signup', {
    title: k.title, kind, action: k.path, events: q.publishedEvents.all(),
    ministries: kind === 'general' ? ministryOptions() : [],
    form: {}, interests: [], availability: [], errors: [], ...extra,
  });
}

for (const kind of Object.keys(KINDS)) {
  app.get(KINDS[kind].path, (req, res) => renderSignup(res, kind));
  app.post(KINDS[kind].path, signupLimiter, (req, res) => {
    const b = req.body;
    if (clean(b.website)) return res.redirect('/'); // honeypot
    const form = {
      name: clean(b.name, 120), email: clean(b.email, 200), phone: clean(b.phone, 40),
      community: clean(b.community, 120), state: clean(b.state, 40),
      arrival: clean(b.arrival, 60), departure: clean(b.departure, 60),
      rite: clean(b.rite, 40), languages: clean(b.languages, 120),
      experience: clean(b.experience, 1500), willing_to_lead: b.willing_to_lead ? 1 : 0,
      accessibility: clean(b.accessibility, 500), notes: clean(b.notes, 1000),
    };
    const validEvents = new Set(q.publishedEvents.all().map(e => e.id));
    const availability = [...new Set([].concat(b.availability || []).map(x => toInt(x, -1)))].filter(id => validEvents.has(id));
    const validRoles = new Set(ministryOptions().map(m => m.role));
    const interests = kind === 'lector' ? ['Lector'] : [...new Set([].concat(b.interests || []).map(x => clean(x, 120)))].filter(r => validRoles.has(r));

    const errors = [];
    if (!form.name) errors.push('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errors.push('Please enter a valid email address.');
    if (!form.phone) errors.push('Please enter a mobile number so coordinators can reach you on site.');
    if (!form.community) errors.push('Please enter your Jesus Youth community or parish.');
    if (kind === 'general' && !interests.length) errors.push('Please choose at least one ministry.');
    if (!availability.length) errors.push('Please choose at least one celebration you are available for.');
    if (!b.consent) errors.push('Please confirm that the liturgy team may contact you about your sign-up.');
    if (errors.length) return renderSignup(res, kind, { form, interests, availability, errors }, 400);

    const token = crypto.randomBytes(18).toString('base64url');
    db.prepare(`INSERT INTO volunteers (name,email,phone,community,state,arrival,departure,rite,languages,experience,willing_to_lead,accessibility,notes,token,kind,interests,availability)
      VALUES (@name,@email,@phone,@community,@state,@arrival,@departure,@rite,@languages,@experience,@willing_to_lead,@accessibility,@notes,@token,@kind,@interests,@availability)`)
      .run({ ...form, token, kind, interests: JSON.stringify(interests), availability: JSON.stringify(availability) });
    res.redirect(`/my/${token}?new=1`);
  });
}

function volunteerByToken(token) {
  return db.prepare('SELECT * FROM volunteers WHERE token = ?').get(String(token));
}
const volunteerSignups = db.prepare(`
  SELECT g.id, g.status, s.role, e.title, e.event_date, e.start_time, e.location, e.rehearsal, e.slug
  FROM signups g JOIN slots s ON s.id = g.slot_id JOIN events e ON e.id = s.event_id
  WHERE g.volunteer_id = ? ORDER BY e.event_date, s.sort`);

app.get('/my/:token', (req, res) => {
  const v = volunteerByToken(req.params.token);
  if (!v) return res.status(404).render('error', { title: 'Link not found', message: 'This sign-up link is not valid. Please contact the liturgy team.' });
  const avail = new Set(parseList(v.availability));
  const availEvents = q.events.all().filter(e => avail.has(e.id));
  res.render('my', { title: 'Your sign-up', v, interests: parseList(v.interests), availEvents, signups: volunteerSignups.all(v.id), isNew: req.query.new === '1' });
});

// Volunteer accepts or declines an assignment made by a coordinator.
app.post('/my/:token/respond/:id', (req, res) => {
  const v = volunteerByToken(req.params.token);
  if (!v) return res.status(404).render('error', { title: 'Link not found', message: 'This sign-up link is not valid.' });
  const status = req.body.answer === 'accept' ? 'confirmed' : 'declined';
  db.prepare('UPDATE signups SET status = ? WHERE id = ? AND volunteer_id = ?').run(status, toInt(req.params.id), v.id);
  flash(req, 'success', status === 'confirmed' ? 'Thank you! Your assignment is confirmed.' : "Thanks for letting us know. A coordinator will find someone else.");
  res.redirect(`/my/${v.token}`);
});

// ---------- Login ----------
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
app.get('/login', (req, res) => res.render('login', { title: 'Coordinator login', next: clean(req.query.next, 200) }));
app.post('/login', loginLimiter, (req, res, next) => {
  passport.authenticate('local', (err, user) => {
    if (err) return next(err);
    if (!user) { flash(req, 'danger', 'Email or password is incorrect.'); return res.redirect('/login'); }
    req.session.regenerate(e1 => {
      if (e1) return next(e1);
      req.logIn(user, e2 => {
        if (e2) return next(e2);
        const dest = clean(req.body.next, 200);
        res.redirect(dest.startsWith('/admin') ? dest : '/admin');
      });
    });
  })(req, res, next);
});
app.post('/logout', (req, res, next) => req.logout(err => err ? next(err) : res.redirect('/')));

// ---------- Coordinator dashboard ----------
const admin = express.Router();
admin.use(requireAuth);

admin.get('/', (req, res) => {
  const events = q.events.all().map(withStats);
  const totals = events.reduce((t, e) => ({ needed: t.needed + e.totals.needed, confirmed: t.confirmed + e.totals.confirmed, pending: t.pending + e.totals.pending, open: t.open + e.totals.open }), { needed: 0, confirmed: 0, pending: 0, open: 0 });
  const vols = db.prepare(`SELECT v.id, v.kind, v.interests, (SELECT COUNT(*) FROM signups g WHERE g.volunteer_id = v.id AND g.status != 'declined') AS n FROM volunteers v`).all();
  const pool = { total: vols.length, lectors: vols.filter(v => v.kind === 'lector').length, general: vols.filter(v => v.kind !== 'lector').length, unassigned: vols.filter(v => !v.n).length };
  // Interest per ministry vs. places needed across all celebrations
  const needByRole = db.prepare(`SELECT s.role, s.pool, SUM(s.needed) AS needed FROM slots s JOIN events e ON e.id = s.event_id GROUP BY s.role, s.pool ORDER BY s.pool DESC, MIN(e.event_date), MIN(s.sort)`).all();
  const interest = {};
  for (const v of vols) for (const r of (v.kind === 'lector' ? ['__lector'] : parseList(v.interests))) interest[r] = (interest[r] || 0) + 1;
  const ministries = needByRole.map(r => ({ ...r, volunteers: r.pool === 'lector' ? (interest.__lector || 0) : (interest[r.role] || 0) }));
  const recent = db.prepare(`SELECT id, name, kind, community, created_at FROM volunteers ORDER BY created_at DESC, id DESC LIMIT 10`).all();
  res.render('admin/dashboard', { title: 'Dashboard', events, totals, pool, ministries, recent });
});

// Everyone in the pool, annotated for one celebration: available? interested in this role? already serving?
function candidatesFor(ev, slots) {
  const vols = db.prepare('SELECT id, name, kind, community, state, interests, availability, experience, willing_to_lead FROM volunteers ORDER BY name').all()
    .map(v => ({ ...v, interests: parseList(v.interests), available: parseList(v.availability).includes(ev.id) }));
  const serving = {}; // volunteer_id -> [role] at this celebration
  for (const s of slots) for (const g of s.signups) if (g.status !== 'declined') (serving[g.volunteer_id] = serving[g.volunteer_id] || []).push(s.role);
  return slots.map(s => {
    const onSlot = new Set(s.signups.map(g => g.volunteer_id));
    const list = vols.filter(v => !onSlot.has(v.id)).map(v => {
      const inPool = s.pool === 'lector' ? v.kind === 'lector' : v.kind !== 'lector';
      const wants = s.pool === 'lector' ? v.kind === 'lector' : v.interests.includes(s.role);
      const tier = v.available && inPool && wants ? 0 : v.available && inPool ? 1 : 2;
      const also = serving[v.id] ? ` (already: ${serving[v.id].join(', ')})` : '';
      return { id: v.id, tier, label: `${v.name} · ${v.community || ''}${v.state ? ', ' + v.state : ''}${also}` };
    });
    return { ...s, candidates: [0, 1, 2].map(t => list.filter(c => c.tier === t)) };
  });
}

admin.get('/events/:id', (req, res) => {
  const ev = q.eventById.get(toInt(req.params.id));
  if (!ev) return res.redirect('/admin');
  const full = withStats(ev);
  full.slots = candidatesFor(ev, full.slots.map(s => ({ ...s, signups: q.slotSignups.all(s.id) })));
  res.render('admin/event', { title: ev.title, ev: full });
});

admin.post('/slots/:id/assign', (req, res) => {
  const s = q.slot.get(toInt(req.params.id));
  if (!s) return res.redirect('/admin');
  const vid = toInt(req.body.volunteer_id, -1);
  const v = db.prepare('SELECT id, name FROM volunteers WHERE id = ?').get(vid);
  if (v) {
    const r = db.prepare('INSERT OR IGNORE INTO signups (slot_id, volunteer_id, status) VALUES (?, ?, ?)').run(s.id, v.id, 'pending');
    const taken = q.takenForSlot.get(s.id).n;
    if (r.changes && taken > s.needed) flash(req, 'warning', `Assigned ${v.name} to ${s.role}. That's more than the ${s.needed} needed.`);
    else flash(req, 'success', `Assigned ${v.name} to ${s.role}. Let them know, and they can accept on their private link.`);
  }
  res.redirect(`/admin/events/${s.event_id}#slot-${s.id}`);
});

const EVENT_FIELDS = ['title', 'subtitle', 'event_date', 'start_time', 'location', 'rite', 'liturgical_day', 'color', 'celebrant', 'homilist', 'concelebrants', 'deacons', 'mc', 'readings', 'rehearsal', 'adoration', 'notes', 'plan_url'];
function eventFromBody(b) {
  const o = {};
  for (const f of EVENT_FIELDS) o[f] = clean(b[f], f === 'notes' ? 3000 : 600);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.event_date)) o.event_date = '2026-12-29';
  if (o.plan_url && !/^https:\/\//.test(o.plan_url)) o.plan_url = '';
  o.published = req_published(b);
  return o;
}
const req_published = b => (b.published ? 1 : 0);
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'event';

admin.post('/events/new', (req, res) => {
  const o = eventFromBody({ ...req.body, published: 0 });
  if (!o.title) { flash(req, 'danger', 'Give the new celebration a title.'); return res.redirect('/admin'); }
  let slug = `${o.event_date}-${slugify(o.title)}`;
  if (q.eventBySlug.get(slug)) slug += '-' + crypto.randomBytes(2).toString('hex');
  const cols = [...EVENT_FIELDS, 'published', 'slug'];
  const info = db.prepare(`INSERT INTO events (${cols.join(',')}) VALUES (${cols.map(c => '@' + c).join(',')})`).run({ ...o, slug });
  flash(req, 'success', 'Celebration created as a draft. Add roles, then tick "Published" to show it publicly.');
  res.redirect(`/admin/events/${info.lastInsertRowid}`);
});

admin.post('/events/:id', (req, res) => {
  const id = toInt(req.params.id);
  const o = eventFromBody(req.body);
  if (!o.title) { flash(req, 'danger', 'Title is required.'); return res.redirect(`/admin/events/${id}`); }
  db.prepare(`UPDATE events SET ${[...EVENT_FIELDS, 'published'].map(f => `${f}=@${f}`).join(',')} WHERE id=@id`).run({ ...o, id });
  flash(req, 'success', 'Details saved.');
  res.redirect(`/admin/events/${id}`);
});

admin.post('/events/:id/delete', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM events WHERE id = ?').run(toInt(req.params.id));
  flash(req, 'success', 'Celebration deleted.');
  res.redirect('/admin');
});

admin.post('/events/:id/slots', (req, res) => {
  const id = toInt(req.params.id);
  const role = clean(req.body.role, 120);
  if (role) {
    const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM slots WHERE event_id = ?').get(id).s;
    db.prepare('INSERT INTO slots (event_id, role, description, needed, open_signup, sort, pool) VALUES (?,?,?,?,1,?,?)')
      .run(id, role, clean(req.body.description, 400), toInt(req.body.needed, 1), sort, req.body.pool === 'lector' ? 'lector' : 'general');
    flash(req, 'success', `Added "${role}".`);
  }
  res.redirect(`/admin/events/${id}#roles`);
});

admin.post('/slots/:id', (req, res) => {
  const s = q.slot.get(toInt(req.params.id));
  if (!s) return res.redirect('/admin');
  db.prepare('UPDATE slots SET role=?, description=?, needed=?, pool=? WHERE id=?')
    .run(clean(req.body.role, 120) || s.role, clean(req.body.description, 400), toInt(req.body.needed, s.needed), req.body.pool === 'lector' ? 'lector' : 'general', s.id);
  flash(req, 'success', 'Role updated.');
  res.redirect(`/admin/events/${s.event_id}#slot-${s.id}`);
});

admin.post('/slots/:id/delete', (req, res) => {
  const s = q.slot.get(toInt(req.params.id));
  if (!s) return res.redirect('/admin');
  const n = db.prepare('SELECT COUNT(*) AS n FROM signups WHERE slot_id = ?').get(s.id).n;
  if (n > 0 && req.user.role !== 'admin') {
    flash(req, 'danger', 'This role has sign-ups. Ask an admin to remove it.');
  } else {
    db.prepare('DELETE FROM slots WHERE id = ?').run(s.id);
    flash(req, 'success', 'Role removed.');
  }
  res.redirect(`/admin/events/${s.event_id}#roles`);
});

admin.post('/signups/:id/status', (req, res) => {
  const status = ['pending', 'confirmed', 'declined'].includes(req.body.status) ? req.body.status : 'pending';
  const row = db.prepare('SELECT g.id, s.event_id, s.id AS slot_id FROM signups g JOIN slots s ON s.id = g.slot_id WHERE g.id = ?').get(toInt(req.params.id));
  if (!row) return res.redirect('/admin');
  db.prepare('UPDATE signups SET status = ?, coordinator_note = ? WHERE id = ?').run(status, clean(req.body.coordinator_note, 500) || null, row.id);
  res.redirect(clean(req.body.back, 200).startsWith('/admin') ? req.body.back : `/admin/events/${row.event_id}#slot-${row.slot_id}`);
});

admin.post('/signups/:id/delete', (req, res) => {
  const row = db.prepare('SELECT g.id, s.event_id, s.id AS slot_id FROM signups g JOIN slots s ON s.id = g.slot_id WHERE g.id = ?').get(toInt(req.params.id));
  if (!row) return res.redirect('/admin');
  db.prepare('DELETE FROM signups WHERE id = ?').run(row.id);
  flash(req, 'success', 'Sign-up removed.');
  res.redirect(`/admin/events/${row.event_id}#slot-${row.slot_id}`);
});

admin.get('/events/:id/runsheet', (req, res) => {
  const ev = q.eventById.get(toInt(req.params.id));
  if (!ev) return res.redirect('/admin');
  const full = withStats(ev);
  full.slots = full.slots.map(s => ({ ...s, signups: q.slotSignups.all(s.id).filter(g => g.status !== 'declined') }));
  res.render('admin/runsheet', { title: `Run sheet · ${ev.title}`, ev: full, printedAt: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }) });
});

function poolRows() {
  const events = Object.fromEntries(q.events.all().map(e => [e.id, e]));
  return db.prepare(`
    SELECT v.*, GROUP_CONCAT(CASE WHEN g.status != 'declined' THEN e.event_date || ' ' || s.role || ' (' || CASE g.status WHEN 'pending' THEN 'assigned' ELSE g.status END || ')' END, '; ') AS roles,
      SUM(CASE WHEN g.status != 'declined' THEN 1 ELSE 0 END) AS n_active
    FROM volunteers v LEFT JOIN signups g ON g.volunteer_id = v.id
      LEFT JOIN slots s ON s.id = g.slot_id LEFT JOIN events e ON e.id = s.event_id
    GROUP BY v.id ORDER BY v.kind DESC, v.name`).all().map(v => ({
      ...v, interests: parseList(v.interests),
      availEvents: parseList(v.availability).map(id => events[id]).filter(Boolean).sort((a, b) => a.event_date.localeCompare(b.event_date)),
    }));
}

admin.get('/volunteers', (req, res) => {
  const term = clean(req.query.q, 100).toLowerCase();
  const kind = ['lector', 'general'].includes(req.query.kind) ? req.query.kind : '';
  const eventId = toInt(req.query.event, 0);
  const unassigned = req.query.unassigned === '1';
  const ministry = clean(req.query.ministry, 120);
  const vols = poolRows().filter(v =>
    (!term || [v.name, v.email, v.community, v.state].some(x => (x || '').toLowerCase().includes(term))) &&
    (!kind || v.kind === kind) &&
    (!eventId || v.availEvents.some(e => e.id === eventId)) &&
    (!ministry || v.interests.includes(ministry)) &&
    (!unassigned || !v.n_active));
  res.render('admin/volunteers', { title: 'Volunteers', vols, filters: { term, kind, eventId, unassigned, ministry }, events: q.events.all(), ministries: ministryOptions().map(m => m.role) });
});

admin.get('/volunteers.csv', (req, res) => {
  const head = ['Pool', 'Name', 'Email', 'Phone', 'Community', 'State', 'Ministries', 'Available for', 'Current assignments', 'Arrival', 'Departure', 'Rite', 'Languages', 'Willing to lead', 'Experience', 'Accessibility', 'Notes', 'Signed up (UTC)'];
  const lines = [head.join(',')].concat(poolRows().map(v => [
    v.kind === 'lector' ? 'Lector' : 'Common', v.name, v.email, v.phone, v.community, v.state, v.interests.join('; '),
    v.availEvents.map(e => `${e.event_date} ${e.title}`).join('; '), v.roles || '', v.arrival, v.departure, v.rite, v.languages,
    v.willing_to_lead ? 'Yes' : 'No', v.experience, v.accessibility, v.notes, v.created_at,
  ].map(csvCell).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-volunteer-pool.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

admin.post('/volunteers/:id/delete', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM volunteers WHERE id = ?').run(toInt(req.params.id));
  flash(req, 'success', 'Volunteer and their sign-ups deleted.');
  res.redirect('/admin/volunteers');
});

const STATUS_LABEL = { pending: 'Assigned (awaiting reply)', confirmed: 'Confirmed', declined: 'Declined' };
const csvCell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // prevent formula injection in Excel/Sheets
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
admin.get('/export.csv', (req, res) => {
  const rows = db.prepare(`
    SELECT e.event_date, e.title AS celebration, s.role, g.status, v.name, v.email, v.phone, v.community, v.state,
      v.arrival, v.departure, v.rite, v.languages, v.willing_to_lead, v.experience, v.accessibility, v.notes, g.coordinator_note, g.created_at AS signed_up
    FROM signups g JOIN slots s ON s.id = g.slot_id JOIN events e ON e.id = s.event_id JOIN volunteers v ON v.id = g.volunteer_id
    ORDER BY e.event_date, e.sort, s.sort, g.status, v.name`).all();
  const head = ['Date', 'Celebration', 'Role', 'Status', 'Name', 'Email', 'Phone', 'Community', 'State', 'Arrival', 'Departure', 'Rite', 'Languages', 'Willing to lead', 'Experience', 'Accessibility', 'Notes', 'Coordinator note', 'Signed up (UTC)'];
  const lines = [head.join(',')].concat(rows.map(r => Object.values(r).map((v, i) => csvCell(i === 13 ? (v ? 'Yes' : 'No') : i === 3 ? STATUS_LABEL[v] : v)).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-liturgy-assignments.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

// Full database backup (admin only)
admin.get('/backup', requireAdmin, async (req, res, next) => {
  try {
    const os = require('os');
    const tmp = path.join(os.tmpdir(), `liturgy-backup-${Date.now()}.db`);
    db.backupTo(tmp);
    res.download(tmp, `jubileeliturgy-backup-${new Date().toISOString().slice(0, 10)}.db`, () => require('fs').unlink(tmp, () => {}));
  } catch (e) { next(e); }
});

// Users
admin.get('/users', requireAdmin, (req, res) => {
  res.render('admin/users', { title: 'Coordinators', users: db.prepare('SELECT id,name,email,role,created_at FROM users ORDER BY role, name').all() });
});
admin.post('/users', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 120), email = clean(req.body.email, 200), pass = String(req.body.password || '');
  const role = req.body.role === 'admin' ? 'admin' : 'coordinator';
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || pass.length < 10) {
    flash(req, 'danger', 'Enter a name, a valid email and a temporary password of at least 10 characters.');
  } else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    flash(req, 'danger', 'A coordinator with that email already exists.');
  } else {
    db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)').run(name, email, bcrypt.hashSync(pass, 12), role);
    flash(req, 'success', `Added ${name}. Share the temporary password privately and ask them to change it under "My account".`);
  }
  res.redirect('/admin/users');
});
admin.post('/users/:id/delete', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  if (id === req.user.id) flash(req, 'danger', "You can't remove your own account.");
  else { db.prepare('DELETE FROM users WHERE id = ?').run(id); flash(req, 'success', 'Coordinator removed.'); }
  res.redirect('/admin/users');
});

admin.get('/account', (req, res) => res.render('admin/account', { title: 'My account' }));
admin.post('/account', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const next = String(req.body.new_password || '');
  if (!bcrypt.compareSync(String(req.body.current_password || ''), u.password_hash)) flash(req, 'danger', 'Current password is incorrect.');
  else if (next.length < 10) flash(req, 'danger', 'New password must be at least 10 characters.');
  else if (next !== req.body.confirm_password) flash(req, 'danger', 'New passwords do not match.');
  else { db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 12), u.id); flash(req, 'success', 'Password changed.'); }
  res.redirect('/admin/account');
});

// Site settings
const SETTING_KEYS = ['site_title', 'site_tagline', 'home_intro', 'resources', 'contact_email'];
admin.get('/settings', requireAdmin, (req, res) => res.render('admin/settings', { title: 'Site text' }));
admin.post('/settings', requireAdmin, (req, res) => {
  const up = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => { for (const k of SETTING_KEYS) up.run(k, clean(req.body[k], 8000)); })();
  flash(req, 'success', 'Site text saved.');
  res.redirect('/admin/settings');
});

app.use('/admin', admin);

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Something went wrong', message: 'Please try again. If it keeps happening, contact the liturgy team.' });
});

app.listen(PORT, () => console.log(`UPSTREAM Liturgy running on port ${PORT} (db: ${db.DB_PATH})`));
