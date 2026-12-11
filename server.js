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
const formularies = require('./formularies');
const fs = require('fs');
const multer = require('multer');
const db = require('./db');
const seed = require('./seed');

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
  res.locals.volunteer = null; // filled in by the volunteer session middleware below
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  res.locals.settings = getSettings();
  res.locals.path = req.path;
  res.locals.fmtDate = fmtDate;
  res.locals.fmtShort = fmtShort;
  res.locals.textBlock = textBlock;
  res.locals.formulary = ev => (ev && ev.rite === 'Roman' ? formularies.describe(ev) : null);
  res.locals.riteName = r => ({ Roman: 'Roman Rite', 'Syro-Malabar': 'Syro-Malabar', Adoration: 'Eucharistic Adoration' }[r] || r);
  next();
});

const MULTIPART_ROUTES = new Set(['/remember']);
const csrfOk = req => {
  const sent = String((req.body && req.body._csrf) || '');
  return sent.length === req.session.csrf.length && crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(req.session.csrf));
};
const csrfFail = res => res.status(403).render('error', { title: 'Session expired', message: 'Your form expired. Please go back, reload the page and try again.' });
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  // File uploads are parsed in their own route, which checks the token right after parsing.
  if (req.is('multipart/form-data') && MULTIPART_ROUTES.has(req.path)) return next();
  if (!csrfOk(req)) return csrfFail(res);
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
    SELECT g.*, v.name, v.age, v.email, v.phone, v.community, v.state, v.experience, v.languages, v.willing_to_lead
    FROM signups g JOIN volunteers v ON v.id = g.volunteer_id
    WHERE g.slot_id = ? ORDER BY CASE g.status WHEN 'confirmed' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, g.created_at`),
  takenForSlot: db.prepare(`SELECT COUNT(*) AS n FROM signups WHERE slot_id = ? AND status IN ('pending','confirmed')`),
  slot: db.prepare('SELECT s.*, e.published FROM slots s JOIN events e ON e.id = s.event_id WHERE s.id = ?'),
};

function withStats(ev) {
  const slots = q.slotStats.all(ev.id).map(s => ({ ...s, external: s.pool === 'external', taken: s.confirmed + s.pending,
    open: s.pool === 'external' ? 0 : Math.max(0, s.needed - s.confirmed - s.pending) }));
  const totals = slots.filter(s => !s.external).reduce((t, s) => ({ needed: t.needed + s.needed, confirmed: t.confirmed + s.confirmed, pending: t.pending + s.pending, open: t.open + s.open }), { needed: 0, confirmed: 0, pending: 0, open: 0 });
  return { ...ev, slots, totals };
}

// ---------- Volunteer session ----------
const volunteerById = id => db.prepare('SELECT * FROM volunteers WHERE id = ?').get(id);
const volunteerAccountByEmail = email => db.prepare('SELECT * FROM volunteers WHERE email = ? AND password_hash IS NOT NULL ORDER BY id LIMIT 1').get(String(email).trim());
const requireVolunteer = (req, res, next) => {
  if (req.volunteer) return next();
  if (req.user) { flash(req, 'info', 'You are logged in as a coordinator. Log out and log in with a volunteer account to sign up.'); return res.redirect('/admin'); }
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
};
app.use((req, res, next) => {
  req.volunteer = null;
  if (req.session.volunteerId) {
    req.volunteer = volunteerById(req.session.volunteerId) || null;
    if (!req.volunteer) delete req.session.volunteerId;
  }
  res.locals.volunteer = req.volunteer;
  next();
});


// ---------- Clergy helpers ----------
// Which ranks may take which role. Deacons may preach; only bishops/priests celebrate, concelebrate or hear confessions.
// 'for' = which celebrations the role applies to: Masses / Qurbana ('mass') or Eucharistic Adoration ('adoration').
const CLERGY_ROLES = [
  { role: 'Principal celebrant', ranks: ['bishop', 'priest'], single: true, for: ['mass'] },
  { role: 'Homilist', ranks: ['bishop', 'priest', 'deacon'], single: true, for: ['mass'] },
  { role: 'Concelebrant', ranks: ['bishop', 'priest'], for: ['mass'] },
  { role: 'Exposition / Benediction', ranks: ['bishop', 'priest', 'deacon'], single: true, for: ['adoration'] },
  { role: 'Adoration lead', ranks: ['bishop', 'priest', 'deacon'], for: ['adoration'] },
  { role: 'Deacon', ranks: ['deacon'], for: ['mass', 'adoration'] },
  { role: 'Confessor', ranks: ['bishop', 'priest'], for: ['mass', 'adoration'] },
];
const eventKind = ev => (ev.rite === 'Adoration' ? 'adoration' : 'mass');
const REQUIRED_CLERGY = { mass: ['Principal celebrant', 'Homilist'], adoration: ['Exposition / Benediction'] };
const RANK_LABEL = { bishop: 'Bishop', priest: 'Priest', deacon: 'Deacon' };
const clergyName = c => [c.title, c.name].filter(Boolean).join(' ');
const clergyForEvent = db.prepare(`SELECT a.*, c.title, c.name, c.rank, c.rite, c.phone, c.email, c.suitability
  FROM clergy_assignments a JOIN clergy c ON c.id = a.clergy_id WHERE a.event_id = ? ORDER BY a.id`);
// Adds assigned clergy to an event; assigned names replace the free-text celebrant/homilist fields.
function withClergy(ev) {
  const all = clergyForEvent.all(ev.id).map(a => ({ ...a, display: clergyName(a) }));
  const active = all.filter(a => a.status !== 'declined');
  const by = role => active.filter(a => a.role === role).map(a => a.display + (a.status === 'pending' ? ' (invited)' : ''));
  const pub = role => active.filter(a => a.role === role).map(a => a.display).join(', ');
  const kind = eventKind(ev);
  return {
    ...ev, clergy: all, kind,
    clergyRoles: CLERGY_ROLES.filter(r => r.for.includes(kind) || all.some(a => a.role === r.role)).map(r => ({ ...r, people: all.filter(a => a.role === r.role) })),
    missingClergy: REQUIRED_CLERGY[kind].filter(role => !active.some(a => a.role === role)),
    // For Adoration the "celebrant" shown is the minister of exposition and Benediction.
    celebrantShown: pub(kind === 'adoration' ? 'Exposition / Benediction' : 'Principal celebrant') || ev.celebrant,
    homilistShown: kind === 'adoration' ? null : (pub('Homilist') || ev.homilist),
    concelebrantsShown: pub('Concelebrant') || ev.concelebrants,
    deaconsShown: pub('Deacon') || ev.deacons,
    celebrantAdmin: by(kind === 'adoration' ? 'Exposition / Benediction' : 'Principal celebrant').join(', '), homilistAdmin: by('Homilist').join(', '),
    leadsShown: pub('Adoration lead'),
  };
}

// ---------- Public pages ----------
app.get('/', (req, res) => {
  const events = q.publishedEvents.all().map(withStats).map(withClergy);
  res.render('home', { title: null, events });
});

app.get('/events/:slug', (req, res) => {
  const ev = q.eventBySlug.get(req.params.slug);
  if (!ev || (!ev.published && !req.user)) return res.status(404).render('error', { title: 'Not found', message: 'That celebration could not be found.' });
  res.render('event', { title: ev.title, ev: withClergy(withStats(ev)) });
});

app.get('/resources', (req, res) => res.render('resources', { title: 'Resources' }));

// Limits are per IP. Conference Wi-Fi puts many people behind one IP, so only FAILED logins count,
// and the other limits are generous; they exist to stop scripted abuse, not normal use.
const signupLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false,
  requestWasSuccessful: (req, res) => !String(res.getHeader('location') || '').startsWith('/login'),
  skipSuccessfulRequests: true,
});
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

const parseList = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const safeNext = (n, fallback) => { const s = clean(n, 200); return s.startsWith('/') && !s.startsWith('//') ? s : fallback; };

// ---------- Volunteer accounts ----------
function startSession(req, cb) {
  // New session id on every login (prevents session fixation); keep nothing from before.
  req.session.regenerate(err => {
    if (err) return cb(err);
    req.session.csrf = crypto.randomBytes(24).toString('hex');
    cb();
  });
}

app.get('/register', (req, res) => {
  if (req.volunteer) return res.redirect('/me');
  res.render('register', { title: 'Create your volunteer account', form: {}, errors: [], next: safeNext(req.query.next, '') });
});
app.post('/register', registerLimiter, (req, res, next) => {
  const b = req.body;
  if (clean(b.website)) return res.redirect('/');
  const form = { name: clean(b.name, 120), email: clean(b.email, 200).toLowerCase(), phone: clean(b.phone, 40), community: clean(b.community, 120), state: clean(b.state, 40) };
  const pass = String(b.password || '');
  const errors = [];
  if (!form.name) errors.push('Please enter your name.');
  if (!EMAIL_RE.test(form.email)) errors.push('Please enter a valid email address.');
  if (!form.phone) errors.push('Please enter a mobile number so coordinators can reach you on site.');
  if (!form.community) errors.push('Please enter your Jesus Youth community or parish.');
  if (pass.length < 8) errors.push('Choose a password of at least 8 characters.');
  if (pass !== b.confirm_password) errors.push('The two passwords do not match.');
  if (EMAIL_RE.test(form.email) && (volunteerAccountByEmail(form.email) || db.prepare('SELECT 1 FROM users WHERE email = ?').get(form.email)))
    errors.push('An account with that email already exists. Please log in instead.');
  const nextUrl = safeNext(b.next, '/me');
  if (errors.length) return res.status(400).render('register', { title: 'Create your volunteer account', form, errors, next: b.next || '' });

  const earlier = db.prepare('SELECT id FROM volunteers WHERE email = ? AND password_hash IS NULL ORDER BY id LIMIT 1').get(form.email);
  const info = earlier
    ? (db.prepare("UPDATE volunteers SET password_hash = ?, last_login = datetime('now') WHERE id = ?").run(bcrypt.hashSync(pass, 12), earlier.id), { lastInsertRowid: earlier.id })
    : db.prepare(`INSERT INTO volunteers (name,email,phone,community,state,token,password_hash,kind,interests,availability,last_login)
    VALUES (?,?,?,?,?,?,?,'general','[]','[]',datetime('now'))`)
    .run(form.name, form.email, form.phone, form.community, form.state, crypto.randomBytes(18).toString('base64url'), bcrypt.hashSync(pass, 12));
  startSession(req, err => {
    if (err) return next(err);
    req.session.volunteerId = Number(info.lastInsertRowid);
    flash(req, 'success', `Welcome, ${form.name.split(' ')[0]}! Your account is ready.`);
    res.redirect(nextUrl);
  });
});

// One login page for coordinators and volunteers.
app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/admin');
  if (req.volunteer) return res.redirect(safeNext(req.query.next, '/me'));
  res.render('login', { title: 'Log in', next: safeNext(req.query.next, '') });
});
app.post('/login', loginLimiter, (req, res, next) => {
  const email = clean(req.body.email, 200);
  const pass = String(req.body.password || '');
  const nextUrl = clean(req.body.next, 200);
  const staff = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (staff && bcrypt.compareSync(pass, staff.password_hash)) {
    return startSession(req, err => {
      if (err) return next(err);
      req.logIn(staff, e2 => e2 ? next(e2) : res.redirect(nextUrl.startsWith('/admin') ? nextUrl : '/admin'));
    });
  }
  const vol = volunteerAccountByEmail(email);
  if (vol && bcrypt.compareSync(pass, vol.password_hash)) {
    return startSession(req, err => {
      if (err) return next(err);
      req.session.volunteerId = vol.id;
      db.prepare("UPDATE volunteers SET last_login = datetime('now') WHERE id = ?").run(vol.id);
      res.redirect(nextUrl.startsWith('/admin') ? '/me' : safeNext(nextUrl, '/me'));
    });
  }
  flash(req, 'danger', 'Email or password is incorrect.');
  res.redirect('/login' + (nextUrl ? '?next=' + encodeURIComponent(nextUrl) : ''));
});
app.post('/logout', (req, res, next) => {
  const done = () => req.session.destroy(() => { res.clearCookie('jl.sid'); res.redirect('/'); });
  if (req.user) return req.logout(err => err ? next(err) : done());
  done();
});

// ---------- Sign-up forms (no login needed; volunteers with accounts get their details filled in) ----------
// Nobody picks a Mass: volunteers give ministries + availability, coordinators assign.
const KINDS = {
  general: { path: '/signup', title: 'Sign up to serve' },
  lector: { path: '/lectors', title: 'Sign up as a lector' },
};
// Sign-up options for a pool ('general' = common form, 'lector' = lector form), in order of first appearance.
// Several roles can share one option (e.g. Thurifer and Mitre bearer are signed up for as "Altar server – Roman Rite").
const RITE_LABEL = { Roman: 'Roman Rite', 'Syro-Malabar': 'Holy Qurbana (Syro-Malabar)', Adoration: 'Eucharistic Adoration & Benediction' };
function signupOptions(pool, { publishedOnly = true } = {}) {
  const rows = db.prepare(`SELECT s.signup_as AS name, s.description, s.pool, e.rite FROM slots s JOIN events e ON e.id = s.event_id
    WHERE ${publishedOnly ? 'e.published = 1 AND ' : ''}s.pool != 'external' AND s.signup_as IS NOT NULL ${pool ? 'AND s.pool = @pool' : ''}
    ORDER BY e.event_date, e.sort, s.sort, s.id`).all(pool ? { pool } : {});
  const seen = new Map();
  for (const r of rows) {
    if (!seen.has(r.name)) seen.set(r.name, { name: r.name, pool: r.pool, description: seed.groupDescriptions[r.name] || r.description, rites: new Set() });
    seen.get(r.name).rites.add(r.rite);
  }
  return [...seen.values()].map(o => {
    let rites = [...o.rites];
    // A Mass option that is also used at Adoration (e.g. altar servers for Benediction) stays under its Mass rite.
    if (rites.length > 1 && rites.includes('Adoration')) rites = rites.filter(r => r !== 'Adoration');
    return { ...o, rites, riteLabel: rites.length === 1 ? (RITE_LABEL[rites[0]] || rites[0]) : 'All celebrations' };
  });
}
// Which of a volunteer's choices fall in each pool.
function membership(interests, optionPools = new Map(signupOptions(null, { publishedOnly: false }).map(o => [o.name, o.pool]))) {
  const m = { general: [], lector: [] };
  for (const i of interests) { const pool = optionPools.get(i); if (pool && m[pool]) m[pool].push(i); }
  return m;
}
const externalTeams = () => db.prepare(`SELECT s.handled_by AS team, GROUP_CONCAT(DISTINCT s.role) AS roles FROM slots s JOIN events e ON e.id = s.event_id
  WHERE e.published = 1 AND s.pool = 'external' GROUP BY s.handled_by ORDER BY s.handled_by`).all();

const PROFILE_FIELDS = ['name', 'age', 'phone', 'community', 'state', 'arrival', 'departure', 'rite', 'languages', 'experience', 'accessibility', 'notes'];
function renderSignup(req, res, kind, extra = {}, status = 200) {
  const v = req.volunteer || {};
  const k = KINDS[kind];
  res.status(status).render('signup', {
    title: k.title, kind, action: k.path, events: q.publishedEvents.all(),
    options: signupOptions(kind), externalTeams: kind === 'general' ? externalTeams() : [],
    form: { ...v }, interests: parseList(v.interests), availability: parseList(v.availability), errors: [],
    alreadyIn: !!req.volunteer && membership(parseList(v.interests))[kind].length > 0,
    ...extra,
  });
}

for (const kind of Object.keys(KINDS)) {
  app.get(KINDS[kind].path, (req, res) => renderSignup(req, res, kind));
  app.post(KINDS[kind].path, signupLimiter, (req, res) => {
    const b = req.body;
    if (clean(b.website)) return res.redirect(KINDS[kind].path);
    const v = req.volunteer;
    const email = v ? v.email : clean(b.email, 200).toLowerCase();
    const form = {
      name: clean(b.name, 120), age: toInt(b.age, null), phone: clean(b.phone, 40), community: clean(b.community, 120), state: clean(b.state, 40),
      arrival: clean(b.arrival, 60), departure: clean(b.departure, 60), rite: clean(b.rite, 40), languages: clean(b.languages, 120),
      experience: clean(b.experience, 1500), accessibility: clean(b.accessibility, 500), notes: clean(b.notes, 1000),
    };
    const willing = b.willing_to_lead ? 1 : 0;
    const validEvents = new Set(q.publishedEvents.all().map(e => e.id));
    const availability = [...new Set([].concat(b.availability || []).map(x => toInt(x, -1)))].filter(id => validEvents.has(id));
    const valid = new Set(signupOptions(kind).map(o => o.name));
    const chosen = [...new Set([].concat(b.interests || []).map(x => clean(x, 120)))].filter(r => valid.has(r));

    const errors = [];
    if (!form.name) errors.push('Please enter your name.');
    if (!v && !EMAIL_RE.test(email)) errors.push('Please enter a valid email address. You will use it to accept or decline your assignments.');
    if (!(form.age >= 8 && form.age <= 100)) { errors.push('Please enter your age (8 to 100).'); form.age = null; }
    if (!form.phone) errors.push('Please enter a mobile number so coordinators can reach you on site.');
    if (!form.community) errors.push('Please enter your Jesus Youth community or parish.');
    if (!chosen.length) errors.push(kind === 'lector' ? 'Please choose Roman Rite, Holy Qurbana or both.' : 'Please choose at least one ministry.');
    if (!availability.length) errors.push('Please choose at least one celebration you are available for.');
    if (!b.consent) errors.push('Please confirm that the liturgy team may contact you about serving.');
    if (errors.length) return renderSignup(req, res, kind, { form: { ...v, ...form, email, willing_to_lead: willing }, interests: chosen, availability, errors }, 400);

    if (!v) {
      // No account: match an earlier sign-up by email and add to it, or start a new record.
      // Adding (never removing) means a mistyped or reused email can't wipe anyone's choices.
      const prev = db.prepare('SELECT * FROM volunteers WHERE email = ? ORDER BY id LIMIT 1').get(email);
      const last = lastName(form.name);
      if (prev) {
        const interests = [...new Set([...parseList(prev.interests), ...chosen])];
        const avail = [...new Set([...parseList(prev.availability), ...availability])];
        const filled = Object.fromEntries(PROFILE_FIELDS.map(f => [f, prev[f] || form[f] || null]));
        filled.age = form.age;
        db.prepare(`UPDATE volunteers SET ${PROFILE_FIELDS.map(f => `${f}=@${f}`).join(',')}, willing_to_lead=MAX(willing_to_lead, @willing), availability=@availability,
          interests=@interests, lector=@lector WHERE id = @id`)
          .run({ ...filled, willing, availability: JSON.stringify(avail), interests: JSON.stringify(interests), lector: membership(interests).lector.length ? 1 : 0, id: prev.id });
      } else {
        db.prepare(`INSERT INTO volunteers (${PROFILE_FIELDS.join(',')}, email, token, kind, willing_to_lead, availability, interests, lector)
          VALUES (${PROFILE_FIELDS.map(f => '@' + f).join(',')}, @email, @token, 'general', @willing, @availability, @interests, @lector)`)
          .run({ ...form, email, token: crypto.randomBytes(18).toString('base64url'), willing, availability: JSON.stringify(availability), interests: JSON.stringify(chosen), lector: kind === 'lector' ? 1 : 0 });
      }
      flash(req, 'success', (prev ? "Thank you! We've added these choices to your earlier sign-up. " : "Thank you! You're in the " + (kind === 'lector' ? 'lector' : 'volunteer') + ' pool. ')
        + 'The liturgy team will make the assignments. Check back here with your last name to see them.');
      return res.redirect('/assignments?last=' + encodeURIComponent(last));
    }

    // Replace this pool's choices; keep the other pool's.
    const other = membership(parseList(v.interests))[kind === 'lector' ? 'general' : 'lector'];
    const interests = [...other, ...chosen];
    db.prepare(`UPDATE volunteers SET ${PROFILE_FIELDS.map(f => `${f}=@${f}`).join(',')}, willing_to_lead=@willing, availability=@availability,
      interests=@interests, lector=@lector WHERE id = @id`)
      .run({ ...form, willing, availability: JSON.stringify(availability), interests: JSON.stringify(interests), lector: membership(interests).lector.length ? 1 : 0, id: v.id });
    flash(req, 'success', kind === 'lector'
      ? "You're in the lector pool. The liturgy team will assign readings and they'll appear here."
      : "Thank you! You're in the volunteer pool. Your assignments will appear here once the team makes them.");
    res.redirect('/me');
  });
}

const volunteerSignups = db.prepare(`
  SELECT g.id, g.status, s.role, e.title, e.event_date, e.start_time, e.location, e.rehearsal, e.slug
  FROM signups g JOIN slots s ON s.id = g.slot_id JOIN events e ON e.id = s.event_id
  WHERE g.volunteer_id = ? ORDER BY e.event_date, s.sort`);

// ---------- Find my assignments (no login: by last name; email to accept or decline) ----------
const normName = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const lastName = name => { const p = String(name || '').trim().split(/\s+/); return p[p.length - 1] || ''; };
const lookupLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false });
const respondLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false });
function lookupByLastName(last) {
  const q2 = normName(last);
  if (q2.length < 2) return [];
  return db.prepare('SELECT id, name, interests FROM volunteers ORDER BY name COLLATE NOCASE').all()
    .filter(v => { const n = normName(v.name); return n === q2 || n.endsWith(' ' + q2); })
    .map(v => ({ id: v.id, name: v.name, signedUp: parseList(v.interests).length > 0,
      signups: volunteerSignups.all(v.id).filter(g => g.status !== 'declined') }))
    .filter(v => v.signedUp || v.signups.length);
}
app.get('/assignments', lookupLimiter, (req, res) => {
  if (req.volunteer && !req.query.last) return res.redirect('/me');
  const last = clean(req.query.last, 60);
  res.render('assignments', { title: 'My assignments', last, people: last ? lookupByLastName(last) : null });
});
app.post('/assignments/respond', respondLimiter, (req, res) => {
  const last = clean(req.body.last, 60);
  const back = '/assignments?last=' + encodeURIComponent(last);
  const g = db.prepare('SELECT g.id, v.email FROM signups g JOIN volunteers v ON v.id = g.volunteer_id WHERE g.id = ?').get(toInt(req.body.id));
  const email = clean(req.body.email, 200).toLowerCase();
  if (!g || !email || String(g.email).toLowerCase() !== email) {
    return res.status(400).render('assignments', { title: 'My assignments', last, people: lookupByLastName(last),
      respondError: { id: toInt(req.body.id), msg: "That email doesn't match the one used to sign up. Use the same email, or contact the liturgy team." } });
  }
  const status = req.body.answer === 'accept' ? 'confirmed' : 'declined';
  db.prepare('UPDATE signups SET status = ? WHERE id = ?').run(status, g.id);
  flash(req, 'success', status === 'confirmed' ? 'Thank you! Your assignment is confirmed.' : 'Thanks for letting us know. A coordinator will find someone else.');
  res.redirect(back);
});

// ---------- My assignments (volunteer, login required) ----------


app.get('/me', requireVolunteer, (req, res) => {
  const v = req.volunteer;
  const avail = new Set(parseList(v.availability));
  res.render('me', {
    title: 'My assignments', v, mine: membership(parseList(v.interests)),
    availEvents: q.events.all().filter(e => avail.has(e.id)), signups: volunteerSignups.all(v.id),
    memorials: db.prepare(`SELECT m.id, m.name, m.date_of_death, e.title AS event_title, e.event_date
      FROM memorials m LEFT JOIN events e ON e.id = m.event_id WHERE m.volunteer_id = ? ORDER BY m.created_at DESC`).all(v.id),
  });
});

app.post('/me/respond/:id', requireVolunteer, (req, res) => {
  const status = req.body.answer === 'accept' ? 'confirmed' : 'declined';
  const r = db.prepare('UPDATE signups SET status = ? WHERE id = ? AND volunteer_id = ?').run(status, toInt(req.params.id), req.volunteer.id);
  if (r.changes) flash(req, 'success', status === 'confirmed' ? 'Thank you! Your assignment is confirmed.' : 'Thanks for letting us know. A coordinator will find someone else.');
  res.redirect('/me');
});

app.post('/me/leave', requireVolunteer, (req, res) => {
  const pool = req.body.pool === 'lector' ? 'lector' : 'general';
  const keep = membership(parseList(req.volunteer.interests))[pool === 'lector' ? 'general' : 'lector'];
  db.prepare('UPDATE volunteers SET interests = ?, lector = ? WHERE id = ?').run(JSON.stringify(keep), pool === 'lector' ? 0 : (keep.length ? 1 : 0), req.volunteer.id);
  flash(req, 'success', pool === 'lector' ? "You've left the lector pool. Existing assignments stay until a coordinator changes them." : "You've left the volunteer pool. Existing assignments stay until a coordinator changes them.");
  res.redirect('/me');
});

app.post('/me/password', requireVolunteer, (req, res) => {
  const next = String(req.body.new_password || '');
  if (!bcrypt.compareSync(String(req.body.current_password || ''), req.volunteer.password_hash)) flash(req, 'danger', 'Current password is incorrect.');
  else if (next.length < 8) flash(req, 'danger', 'New password must be at least 8 characters.');
  else if (next !== req.body.confirm_password) flash(req, 'danger', 'New passwords do not match.');
  else { db.prepare('UPDATE volunteers SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 12), req.volunteer.id); flash(req, 'success', 'Password changed.'); }
  res.redirect('/me#account');
});

// ---------- In memoriam (login required) ----------
const MEMORIAL_FIELDS = { name: 120, date_of_death: 10, community: 120, involvement: 1500, biography: 2500, relationship: 120 };
function memorialFromBody(b) {
  const m = {};
  for (const [k, max] of Object.entries(MEMORIAL_FIELDS)) m[k] = clean(b[k], max);
  return m;
}
function memorialErrors(m, b) {
  const errors = [];
  const today = new Date().toISOString().slice(0, 10);
  if (!m.name) errors.push('Please enter the name of the person to be remembered.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.date_of_death) || isNaN(Date.parse(m.date_of_death))) errors.push('Please enter the date of death.');
  else if (m.date_of_death > today) errors.push('The date of death cannot be in the future.');
  if (!m.involvement) errors.push('Please describe their involvement in Jesus Youth.');
  if (!m.biography) errors.push('Please write a short biography.');
  if (!b.permission) errors.push("Please confirm that the family is comfortable with this being shared.");
  return errors;
}

// Open to everyone: no account needed. Logged-in volunteers get their details filled in.
const memorialLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const submitterFromReq = req => req.volunteer ? { sname: req.volunteer.name, semail: req.volunteer.email, sphone: req.volunteer.phone || '' }
  : req.user ? { sname: req.user.name, semail: req.user.email, sphone: '' } : null;
app.get('/remember', (req, res) => {
  res.render('remember', { title: 'Remembering our departed', form: {}, errors: [], submitter: submitterFromReq(req) });
});
// ----- Memorial photos: up to 3 per name, stored next to the database (not in the app folder, so deploys keep them).
const PHOTO_DIR = path.join(path.dirname(db.DB_PATH), 'memorial-photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
const MAX_PHOTOS = 3;
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: MAX_PHOTOS, fields: 40, fieldSize: 10 * 1024 } }).array('photos', MAX_PHOTOS);
// Trust the file's bytes, not its name or the browser's label.
function imageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
function deleteMemorialPhotos(memorialId) {
  for (const p of db.prepare('SELECT filename FROM memorial_photos WHERE memorial_id = ?').all(memorialId)) {
    fs.rmSync(path.join(PHOTO_DIR, p.filename), { force: true });
  }
}
const UPLOAD_ERRORS = {
  LIMIT_FILE_SIZE: 'Each photo must be under 8 MB.',
  LIMIT_FILE_COUNT: `Please choose up to ${MAX_PHOTOS} photos.`,
  LIMIT_UNEXPECTED_FILE: `Please choose up to ${MAX_PHOTOS} photos.`,
};

app.post('/remember', memorialLimiter, (req, res, next) => photoUpload(req, res, err => {
  req.body = req.body || {};
  if (!csrfOk(req)) return csrfFail(res);
  if (err && !UPLOAD_ERRORS[err.code]) return next(err);
  if (clean(req.body.website)) return res.redirect('/remember');
  const m = memorialFromBody(req.body);
  const known = submitterFromReq(req);
  const s = known || { sname: clean(req.body.submitter_name, 120), semail: clean(req.body.submitter_email, 200).toLowerCase(), sphone: clean(req.body.submitter_phone, 40) };
  const errors = memorialErrors(m, req.body);
  if (!known) {
    if (!s.sname) errors.push('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.semail)) errors.push('Please enter your email so the liturgy team can reach you with any questions.');
  }
  if (err) errors.push(UPLOAD_ERRORS[err.code]);
  const files = (req.files || []).filter(f => f.size > 0);
  const photos = files.map(f => ({ f, t: imageType(f.buffer) }));
  if (photos.some(p => !p.t)) errors.push('Photos must be JPEG, PNG or WebP images.');
  if (errors.length) {
    if (files.length) errors.push('Please choose the photos again; they are not kept when the form has a problem.');
    return res.status(400).render('remember', { title: 'Remembering our departed', form: { ...m, submitter_name: s.sname, submitter_email: s.semail, submitter_phone: s.sphone }, errors, submitter: known });
  }
  const id = db.prepare(`INSERT INTO memorials (volunteer_id, name, date_of_death, community, involvement, biography, relationship, submitter_name, submitter_email, submitter_phone)
    VALUES (@vid, @name, @date_of_death, @community, @involvement, @biography, @relationship, @sname, @semail, @sphone)`)
    .run({ ...m, ...s, vid: req.volunteer ? req.volunteer.id : null }).lastInsertRowid;
  for (const { f, t } of photos) {
    const filename = `${id}-${crypto.randomBytes(12).toString('hex')}.${t.ext}`;
    fs.writeFileSync(path.join(PHOTO_DIR, filename), f.buffer);
    db.prepare('INSERT INTO memorial_photos (memorial_id, filename, mime, bytes) VALUES (?,?,?,?)').run(id, filename, t.mime, f.size);
  }
  const withPhotos = photos.length ? ` We received ${photos.length === 1 ? 'the photo' : `${photos.length} photos`}.` : '';
  if (req.volunteer) {
    flash(req, 'success', `Thank you. ${m.name} will be remembered in prayer.${withPhotos} The liturgy team will choose the Mass, and it will show under My assignments.`);
    return res.redirect('/me#memorials');
  }
  flash(req, 'success', `Thank you. ${m.name} will be remembered in prayer at the Jubilee.${withPhotos} The liturgy team will choose the Mass and may contact you with any questions. You can submit another name below.`);
  res.redirect('/remember');
}));
app.post('/me/memorials/:id/delete', requireVolunteer, (req, res) => {
  const mine = db.prepare('SELECT id FROM memorials WHERE id = ? AND volunteer_id = ?').get(toInt(req.params.id), req.volunteer.id);
  if (mine) deleteMemorialPhotos(mine.id);
  const r = db.prepare('DELETE FROM memorials WHERE id = ? AND volunteer_id = ?').run(toInt(req.params.id), req.volunteer.id);
  if (r.changes) flash(req, 'success', 'The name has been withdrawn.');
  res.redirect('/me#memorials');
});

// Old private links from before accounts existed.
app.get('/my/:token', (req, res) => res.redirect('/login?next=/me'));

// ---------- Coordinator dashboard ----------
const admin = express.Router();
admin.use(requireAuth);

admin.get('/', (req, res) => {
  const events = q.events.all().map(withStats).map(withClergy);
  const totals = events.reduce((t, e) => ({ needed: t.needed + e.totals.needed, confirmed: t.confirmed + e.totals.confirmed, pending: t.pending + e.totals.pending, open: t.open + e.totals.open }), { needed: 0, confirmed: 0, pending: 0, open: 0 });
  const opts = signupOptions(null, { publishedOnly: false });
  const optPools = new Map(opts.map(o => [o.name, o.pool]));
  const vols = db.prepare(`SELECT v.id, v.interests, (SELECT COUNT(*) FROM signups g WHERE g.volunteer_id = v.id AND g.status != 'declined') AS n FROM volunteers v`).all()
    .map(v => ({ ...v, interests: parseList(v.interests), m: membership(parseList(v.interests), optPools) })).filter(v => v.m.lector.length || v.m.general.length);
  const pool = { total: vols.length, lectors: vols.filter(v => v.m.lector.length).length, general: vols.filter(v => v.m.general.length).length, unassigned: vols.filter(v => !v.n).length,
    accounts: db.prepare('SELECT COUNT(*) AS n FROM volunteers WHERE password_hash IS NOT NULL').get().n };
  // Interest per ministry vs. places needed across all celebrations
  const needBy = Object.fromEntries(db.prepare(`SELECT s.signup_as AS name, SUM(s.needed) AS needed FROM slots s WHERE s.pool != 'external' GROUP BY s.signup_as`).all().map(r => [r.name, r.needed]));
  const interest = {};
  for (const v of vols) for (const r of v.interests) interest[r] = (interest[r] || 0) + 1;
  const ministries = [...opts.filter(o => o.pool === 'lector'), ...opts.filter(o => o.pool !== 'lector')]
    .map(o => ({ role: o.name, pool: o.pool, needed: needBy[o.name] || 0, volunteers: interest[o.name] || 0 }));
  const teams = externalTeams();
  const memorials = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(event_id IS NULL), 0) AS unassigned FROM memorials').get();
  const recent = db.prepare(`SELECT id, name, lector, interests, community, created_at FROM volunteers ORDER BY created_at DESC, id DESC LIMIT 10`).all()
    .map(v => ({ ...v, interests: parseList(v.interests) }));
  res.render('admin/dashboard', { title: 'Dashboard', events, totals, pool, ministries, teams, memorials, recent: recent.map(r => ({ ...r, m: membership(r.interests, optPools) })) });
});

// Everyone in the pool, annotated for one celebration: available? interested in this role? already serving?
function candidatesFor(ev, slots) {
  const optPools = new Map(signupOptions(null, { publishedOnly: false }).map(o => [o.name, o.pool]));
  const vols = db.prepare('SELECT id, name, age, lector, community, state, interests, availability, experience, willing_to_lead FROM volunteers ORDER BY name').all()
    .map(v => { const interests = parseList(v.interests); return { ...v, interests, m: membership(interests, optPools), available: parseList(v.availability).includes(ev.id) }; });
  const serving = {}; // volunteer_id -> [role] at this celebration
  for (const s of slots) for (const g of s.signups) if (g.status !== 'declined') (serving[g.volunteer_id] = serving[g.volunteer_id] || []).push(s.role);
  return slots.map(s => {
    if (s.pool === 'external') return { ...s, candidates: [[], [], []] };
    const onSlot = new Set(s.signups.map(g => g.volunteer_id));
    const list = vols.filter(v => !onSlot.has(v.id)).map(v => {
      const inPool = (v.m[s.pool] || []).length > 0;
      const wants = v.interests.includes(s.signup_as);
      const tier = v.available && inPool && wants ? 0 : v.available && inPool ? 1 : 2;
      const also = serving[v.id] ? ` (already: ${serving[v.id].join(', ')})` : '';
      return { id: v.id, tier, label: `${v.name}${v.age ? ` (${v.age}${v.age < 18 ? ', minor' : ''})` : ''} · ${v.community || ''}${v.state ? ', ' + v.state : ''}${also}` };
    });
    return { ...s, candidates: [0, 1, 2].map(t => list.filter(c => c.tier === t)) };
  });
}

admin.get('/events/:id', (req, res) => {
  const ev = q.eventById.get(toInt(req.params.id));
  if (!ev) return res.redirect('/admin');
  const full = withClergy(withStats(ev));
  full.slots = candidatesFor(ev, full.slots.map(s => ({ ...s, signups: q.slotSignups.all(s.id) })));
  const clergyList = db.prepare('SELECT * FROM clergy ORDER BY CASE rank WHEN \'bishop\' THEN 0 WHEN \'priest\' THEN 1 ELSE 2 END, name COLLATE NOCASE').all();
  res.render('admin/event', { title: ev.title, ev: full, formularies, guidance: formularies.guidance(full), clergyList, CLERGY_ROLES, RANK_LABEL, clergyName, optionNames: signupOptions(null, { publishedOnly: false }).map(o => o.name) });
});

admin.post('/slots/:id/assign', (req, res) => {
  const s = q.slot.get(toInt(req.params.id));
  if (!s) return res.redirect('/admin');
  if (s.pool === 'external') { flash(req, 'warning', `${s.role} is handled by ${s.handled_by || 'another team'}.`); return res.redirect(`/admin/events/${s.event_id}#slot-${s.id}`); }
  const vid = toInt(req.body.volunteer_id, -1);
  const v = db.prepare('SELECT id, name FROM volunteers WHERE id = ?').get(vid);
  if (v) {
    const r = db.prepare('INSERT OR IGNORE INTO signups (slot_id, volunteer_id, status) VALUES (?, ?, ?)').run(s.id, v.id, 'pending');
    const taken = q.takenForSlot.get(s.id).n;
    if (r.changes && taken > s.needed) flash(req, 'warning', `Assigned ${v.name} to ${s.role}. That's more than the ${s.needed} needed.`);
    else flash(req, 'success', `Assigned ${v.name} to ${s.role}. It now shows on their My assignments page for them to accept.`);
  }
  res.redirect(`/admin/events/${s.event_id}#slot-${s.id}`);
});

const EVENT_FIELDS = ['title', 'subtitle', 'event_date', 'start_time', 'location', 'rite', 'liturgical_day', 'color', 'celebrant', 'homilist', 'concelebrants', 'deacons', 'mc', 'readings', 'rehearsal', 'adoration', 'notes', 'plan_url', 'formulary', 'formulary_status', 'formulary_note', 'reading1', 'psalm', 'reading2', 'gospel', 'lectionary'];
function eventFromBody(b) {
  const o = {};
  for (const f of EVENT_FIELDS) o[f] = clean(b[f], { notes: 3000, readings: 8000, formulary_note: 1000, reading1: 1500, psalm: 1500, reading2: 1500, gospel: 1500, lectionary: 120 }[f] || 600);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.event_date)) o.event_date = '2026-12-29';
  if (o.plan_url && !/^https:\/\//.test(o.plan_url)) o.plan_url = '';
  // Formulary: a listed Mass, or free text when "Other" is chosen; only for Roman Rite Masses.
  if (b.formulary === '__other') o.formulary = clean(b.formulary_other, 200);
  if (o.rite !== 'Roman' || !o.formulary || o.formulary === formularies.PROPER) { o.formulary = null; o.formulary_status = null; o.formulary_note = o.rite === 'Roman' ? o.formulary_note : ''; }
  else if (!formularies.STATUSES.includes(o.formulary_status)) o.formulary_status = 'Proposed';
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

function slotFields(b, role) {
  const pool = ['general', 'lector', 'external'].includes(b.pool) ? b.pool : 'general';
  return pool === 'external'
    ? { pool, signup_as: null, handled_by: clean(b.handled_by, 120) || 'Another team' }
    : { pool, signup_as: clean(b.signup_as, 120) || role, handled_by: null };
}

admin.post('/events/:id/slots', (req, res) => {
  const id = toInt(req.params.id);
  const role = clean(req.body.role, 120);
  if (role) {
    const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS s FROM slots WHERE event_id = ?').get(id).s;
    const f = slotFields(req.body, role);
    db.prepare('INSERT INTO slots (event_id, role, description, needed, open_signup, sort, pool, signup_as, handled_by) VALUES (?,?,?,?,1,?,?,?,?)')
      .run(id, role, clean(req.body.description, 400), toInt(req.body.needed, 1), sort, f.pool, f.signup_as, f.handled_by);
    flash(req, 'success', `Added "${role}".`);
  }
  res.redirect(`/admin/events/${id}#roles`);
});

admin.post('/slots/:id', (req, res) => {
  const s = q.slot.get(toInt(req.params.id));
  if (!s) return res.redirect('/admin');
  const role = clean(req.body.role, 120) || s.role;
  const f = slotFields(req.body, role);
  db.prepare('UPDATE slots SET role=?, description=?, needed=?, pool=?, signup_as=?, handled_by=? WHERE id=?')
    .run(role, clean(req.body.description, 400), toInt(req.body.needed, s.needed), f.pool, f.signup_as, f.handled_by, s.id);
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
  const full = withClergy(withStats(ev));
  full.slots = full.slots.map(s => ({ ...s, signups: q.slotSignups.all(s.id).filter(g => g.status !== 'declined') }));
  full.memorials = db.prepare('SELECT name, date_of_death, community FROM memorials WHERE event_id = ? ORDER BY name COLLATE NOCASE').all(ev.id);
  res.render('admin/runsheet', { title: `Run sheet · ${ev.title}`, ev: full, printedAt: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }) });
});

function poolRows() {
  const optPools = new Map(signupOptions(null, { publishedOnly: false }).map(o => [o.name, o.pool]));
  const events = Object.fromEntries(q.events.all().map(e => [e.id, e]));
  return db.prepare(`
    SELECT v.*, GROUP_CONCAT(CASE WHEN g.status != 'declined' THEN e.event_date || ' ' || s.role || ' (' || CASE g.status WHEN 'pending' THEN 'assigned' ELSE g.status END || ')' END, '; ') AS roles,
      SUM(CASE WHEN g.status != 'declined' THEN 1 ELSE 0 END) AS n_active
    FROM volunteers v LEFT JOIN signups g ON g.volunteer_id = v.id
      LEFT JOIN slots s ON s.id = g.slot_id LEFT JOIN events e ON e.id = s.event_id
    GROUP BY v.id ORDER BY v.name`).all().map(v => ({
      ...v, interests: parseList(v.interests), m: membership(parseList(v.interests), optPools),
      availEvents: parseList(v.availability).map(id => events[id]).filter(Boolean).sort((a, b) => a.event_date.localeCompare(b.event_date)),
    }));
}

admin.get('/volunteers', (req, res) => {
  const term = clean(req.query.q, 100).toLowerCase();
  const kind = ['lector', 'general', 'none'].includes(req.query.kind) ? req.query.kind : '';
  const eventId = toInt(req.query.event, 0);
  const unassigned = req.query.unassigned === '1';
  const ministry = clean(req.query.ministry, 120);
  const vols = poolRows().filter(v =>
    (!term || [v.name, v.email, v.community, v.state].some(x => (x || '').toLowerCase().includes(term))) &&
    (!kind || (kind === 'none' ? !v.m.lector.length && !v.m.general.length : v.m[kind].length > 0)) &&
    (!eventId || v.availEvents.some(e => e.id === eventId)) &&
    (!ministry || v.interests.includes(ministry)) &&
    (!unassigned || !v.n_active));
  const staffEmails = new Set(db.prepare('SELECT lower(email) AS e FROM users').all().map(r => r.e));
  res.render('admin/volunteers', { title: 'Volunteers', vols, staffEmails, originalUrl: req.originalUrl, filters: { term, kind, eventId, unassigned, ministry }, events: q.events.all(), ministries: signupOptions(null, { publishedOnly: false }).map(o => o.name) });
});

admin.get('/volunteers.csv', (req, res) => {
  const head = ['Pool', 'Name', 'Age', 'Email', 'Phone', 'Community', 'State', 'Ministries', 'Available for', 'Current assignments', 'Arrival', 'Departure', 'Rite', 'Languages', 'Willing to lead', 'Experience', 'Accessibility', 'Notes', 'Signed up (UTC)'];
  const lines = [head.join(',')].concat(poolRows().map(v => [
    [v.m.lector.length ? 'Lector' : '', v.m.general.length ? 'Common' : ''].filter(Boolean).join(' + ') || 'Not signed up yet', v.name, v.age, v.email, v.phone, v.community, v.state, v.interests.join('; '),
    v.availEvents.map(e => `${e.event_date} ${e.title}`).join('; '), v.roles || '', v.arrival, v.departure, v.rite, v.languages,
    v.willing_to_lead ? 'Yes' : 'No', v.experience, v.accessibility, v.notes, v.created_at,
  ].map(csvCell).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-volunteer-pool.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

admin.post('/volunteers/:id/password', requireAdmin, (req, res) => {
  const v = volunteerById(toInt(req.params.id));
  const pass = String(req.body.password || '');
  if (!v) return res.redirect('/admin/volunteers');
  if (pass.length < 8) flash(req, 'danger', 'Temporary password must be at least 8 characters.');
  else {
    db.prepare('UPDATE volunteers SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(pass, 12), v.id);
    db.prepare('DELETE FROM sessions WHERE sess LIKE ? OR sess LIKE ?').run(`%"volunteerId":${v.id},%`, `%"volunteerId":${v.id}}%`); // sign them out everywhere
    flash(req, 'success', `Set a temporary password for ${v.name}. Share it privately and ask them to change it on My assignments.`);
  }
  res.redirect('/admin/volunteers?q=' + encodeURIComponent(v.email));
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
    SELECT e.event_date, e.title AS celebration, s.role, g.status, v.name, v.age, v.email, v.phone, v.community, v.state,
      v.arrival, v.departure, v.rite, v.languages, v.willing_to_lead, v.experience, v.accessibility, v.notes, g.coordinator_note, g.created_at AS signed_up
    FROM signups g JOIN slots s ON s.id = g.slot_id JOIN events e ON e.id = s.event_id JOIN volunteers v ON v.id = g.volunteer_id
    ORDER BY e.event_date, e.sort, s.sort, g.status, v.name`).all();
  const head = ['Date', 'Celebration', 'Role', 'Status', 'Name', 'Age', 'Email', 'Phone', 'Community', 'State', 'Arrival', 'Departure', 'Rite', 'Languages', 'Willing to lead', 'Experience', 'Accessibility', 'Notes', 'Coordinator note', 'Signed up (UTC)'];
  const lines = [head.join(',')].concat(rows.map(r => Object.values(r).map((v, i) => csvCell(i === 14 ? (v ? 'Yes' : 'No') : i === 3 ? STATUS_LABEL[v] : v)).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-liturgy-assignments.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

// ---------- Clergy roster (coordinators) ----------
const CLERGY_FIELDS = { title: 40, name: 120, rite: 40, diocese: 120, phone: 40, email: 200, languages: 120, arrival: 60, departure: 60, notes: 1000 };
function clergyFromBody(b) {
  const c = {};
  for (const [k, max] of Object.entries(CLERGY_FIELDS)) c[k] = clean(b[k], max) || null;
  c.rank = ['bishop', 'priest', 'deacon'].includes(b.rank) ? b.rank : 'priest';
  if (!c.title) c.title = { bishop: 'Bishop', priest: 'Fr.', deacon: 'Deacon' }[c.rank];
  c.suitability = b.suitability ? 1 : 0;
  return c;
}
const clergyOrder = "CASE c.rank WHEN 'bishop' THEN 0 WHEN 'priest' THEN 1 ELSE 2 END, c.name COLLATE NOCASE";

admin.get('/clergy', (req, res) => {
  const rank = ['bishop', 'priest', 'deacon'].includes(req.query.rank) ? req.query.rank : '';
  const rows = db.prepare(`SELECT c.*,
      (SELECT GROUP_CONCAT(e.event_date || '|' || e.title || '|' || a.role || '|' || a.status, '\n') FROM clergy_assignments a JOIN events e ON e.id = a.event_id WHERE a.clergy_id = c.id) AS asg
    FROM clergy c ${rank ? 'WHERE c.rank = @rank' : ''} ORDER BY ${clergyOrder}`).all(rank ? { rank } : {})
    .map(c => ({ ...c, assignments: (c.asg || '').split('\n').filter(Boolean).map(x => { const [date, title, role, status] = x.split('|'); return { date, title, role, status }; }).sort((a, b) => a.date.localeCompare(b.date)) }));
  const counts = db.prepare("SELECT rank, COUNT(*) AS n FROM clergy GROUP BY rank").all().reduce((o, r) => ({ ...o, [r.rank]: r.n }), {});
  res.render('admin/clergy', { title: 'Clergy', rows, rank, counts, RANK_LABEL, clergyName, events: q.events.all().map(withClergy) });
});

admin.post('/clergy', (req, res) => {
  const c = clergyFromBody(req.body);
  if (!c.name) { flash(req, 'danger', 'Enter a name.'); return res.redirect('/admin/clergy#add'); }
  const info = db.prepare(`INSERT INTO clergy (title,name,rank,rite,diocese,phone,email,languages,arrival,departure,suitability,notes)
    VALUES (@title,@name,@rank,@rite,@diocese,@phone,@email,@languages,@arrival,@departure,@suitability,@notes)`).run(c);
  flash(req, 'success', `Added ${clergyName(c)}. Assign them from any celebration's page.`);
  res.redirect(req.body.back && String(req.body.back).startsWith('/admin/events/') ? req.body.back : `/admin/clergy#c-${info.lastInsertRowid}`);
});

admin.get('/clergy/print', (req, res) => {
  const events = q.events.all().map(withStats).map(withClergy);
  res.render('admin/clergy-print', { title: 'Clergy schedule', events, printedAt: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }) });
});

admin.get('/clergy.csv', (req, res) => {
  const rows = db.prepare(`SELECT e.event_date, e.title AS celebration, a.role, a.status, c.title, c.name, c.rank, c.rite, c.diocese, c.phone, c.email, c.suitability, a.note
    FROM clergy_assignments a JOIN clergy c ON c.id = a.clergy_id JOIN events e ON e.id = a.event_id ORDER BY e.event_date, e.sort, a.role, c.name`).all();
  const head = ['Date', 'Celebration', 'Role', 'Status', 'Name', 'Rank', 'Rite', 'Diocese / eparchy', 'Phone', 'Email', 'Suitability letter', 'Note'];
  const label = { pending: 'Invited', confirmed: 'Confirmed', declined: 'Declined' };
  const lines = [head.join(',')].concat(rows.map(r => [r.event_date, r.celebration, r.role, label[r.status], clergyName(r), RANK_LABEL[r.rank], r.rite, r.diocese, r.phone, r.email, r.suitability ? 'Received' : 'Not yet', r.note].map(csvCell).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-clergy-schedule.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

admin.get('/clergy/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM clergy WHERE id = ?').get(toInt(req.params.id));
  if (!c) return res.redirect('/admin/clergy');
  const schedule = db.prepare(`SELECT a.*, e.title, e.event_date, e.start_time, e.id AS event_id FROM clergy_assignments a JOIN events e ON e.id = a.event_id
    WHERE a.clergy_id = ? ORDER BY e.event_date, e.sort, a.id`).all(c.id);
  res.render('admin/clergy-edit', { title: clergyName(c), c, schedule, RANK_LABEL, clergyName });
});

admin.post('/clergy/:id', (req, res) => {
  const id = toInt(req.params.id);
  const old = db.prepare('SELECT * FROM clergy WHERE id = ?').get(id);
  if (!old) return res.redirect('/admin/clergy');
  const c = clergyFromBody(req.body);
  if (!c.name) { flash(req, 'danger', 'Name is required.'); return res.redirect(`/admin/clergy/${id}`); }
  // A rank change must still fit their roles (e.g. a deacon can't stay principal celebrant).
  const bad = db.prepare('SELECT DISTINCT role FROM clergy_assignments WHERE clergy_id = ?').all(id)
    .map(r => r.role).filter(role => { const def = CLERGY_ROLES.find(x => x.role === role); return def && !def.ranks.includes(c.rank); });
  if (bad.length) { flash(req, 'danger', `Can't change to ${RANK_LABEL[c.rank].toLowerCase()} while assigned as ${bad.join(', ')}. Remove those assignments first.`); return res.redirect(`/admin/clergy/${id}`); }
  db.prepare(`UPDATE clergy SET title=@title, name=@name, rank=@rank, rite=@rite, diocese=@diocese, phone=@phone, email=@email, languages=@languages,
    arrival=@arrival, departure=@departure, suitability=@suitability, notes=@notes WHERE id=@id`).run({ ...c, id });
  flash(req, 'success', 'Saved.');
  res.redirect(`/admin/clergy/${id}`);
});

admin.post('/clergy/:id/delete', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM clergy WHERE id = ?').run(toInt(req.params.id));
  flash(req, 'success', 'Removed from the clergy list, with their assignments.');
  res.redirect('/admin/clergy');
});

// Assign clergy to a celebration.
admin.post('/events/:id/clergy', (req, res) => {
  const ev = q.eventById.get(toInt(req.params.id));
  if (!ev) return res.redirect('/admin');
  const back = `/admin/events/${ev.id}#clergy`;
  const c = db.prepare('SELECT * FROM clergy WHERE id = ?').get(toInt(req.body.clergy_id));
  const def = CLERGY_ROLES.find(r => r.role === req.body.role);
  if (!c || !def) { flash(req, 'danger', 'Choose a member of the clergy and a role.'); return res.redirect(back); }
  if (!def.for.includes(eventKind(ev))) { flash(req, 'danger', `${def.role} isn't a role at ${eventKind(ev) === 'adoration' ? 'Eucharistic Adoration' : 'Mass'}.`); return res.redirect(back); }
  if (!def.ranks.includes(c.rank)) {
    flash(req, 'danger', `${clergyName(c)} is a ${RANK_LABEL[c.rank].toLowerCase()}; ${def.role} needs a ${def.ranks.map(r => RANK_LABEL[r].toLowerCase()).join(' or ')}.`);
    return res.redirect(back);
  }
  const status = ['pending', 'confirmed'].includes(req.body.status) ? req.body.status : 'pending';
  const r = db.prepare('INSERT OR IGNORE INTO clergy_assignments (event_id, clergy_id, role, status, note) VALUES (?,?,?,?,?)')
    .run(ev.id, c.id, def.role, status, clean(req.body.note, 300) || null);
  if (!r.changes) { flash(req, 'warning', `${clergyName(c)} is already ${def.role} at this celebration.`); return res.redirect(back); }
  const warnings = [];
  if (def.single) {
    const others = db.prepare("SELECT c.title, c.name FROM clergy_assignments a JOIN clergy c ON c.id = a.clergy_id WHERE a.event_id = ? AND a.role = ? AND a.clergy_id != ? AND a.status != 'declined'").all(ev.id, def.role, c.id);
    if (others.length) warnings.push(`${others.map(clergyName).join(', ')} is also ${def.role}.`);
  }
  if (def.role === 'Principal celebrant' && db.prepare("SELECT 1 FROM clergy_assignments WHERE event_id = ? AND clergy_id = ? AND role = 'Concelebrant' AND status != 'declined'").get(ev.id, c.id))
    warnings.push('They are also listed as a concelebrant here.');
  if (c.rank !== 'deacon' && c.rite && ev.rite && c.rite !== ev.rite && ['Principal celebrant', 'Concelebrant'].includes(def.role))
    warnings.push(`They are ${c.rite} and this is a ${ev.rite === 'Roman' ? 'Roman Rite' : ev.rite} celebration; check bi-ritual faculties.`);
  if (['bishop', 'priest'].includes(c.rank) && !c.suitability) warnings.push('Letter of suitability / celebret not yet marked as received.');
  flash(req, warnings.length ? 'warning' : 'success', `Assigned ${clergyName(c)} as ${def.role}. ${warnings.join(' ')}`.trim());
  res.redirect(back);
});

admin.post('/clergy-assignments/:id/status', (req, res) => {
  const a = db.prepare('SELECT * FROM clergy_assignments WHERE id = ?').get(toInt(req.params.id));
  if (!a) return res.redirect('/admin');
  const status = ['pending', 'confirmed', 'declined'].includes(req.body.status) ? req.body.status : 'pending';
  db.prepare('UPDATE clergy_assignments SET status = ? WHERE id = ?').run(status, a.id);
  res.redirect(safeNext(req.body.back, `/admin/events/${a.event_id}#clergy`));
});

admin.post('/clergy-assignments/:id/delete', (req, res) => {
  const a = db.prepare('SELECT * FROM clergy_assignments WHERE id = ?').get(toInt(req.params.id));
  if (a) { db.prepare('DELETE FROM clergy_assignments WHERE id = ?').run(a.id); flash(req, 'success', 'Clergy assignment removed.'); }
  res.redirect(safeNext(req.body.back, a ? `/admin/events/${a.event_id}#clergy` : '/admin'));
});

// ---------- In memoriam (coordinators) ----------
const photosFor = db.prepare('SELECT id, mime, bytes FROM memorial_photos WHERE memorial_id = ? ORDER BY id');
const memorialsQuery = (where = '', params = {}) => db.prepare(`SELECT m.*, e.title AS event_title, e.event_date, e.start_time
  FROM memorials m LEFT JOIN events e ON e.id = m.event_id ${where} ORDER BY m.name COLLATE NOCASE`).all(params)
  .map(m => ({ ...m, photos: photosFor.all(m.id) }));

admin.get('/memorials', (req, res) => {
  const f = { event: clean(req.query.event, 12), q: clean(req.query.q, 100).toLowerCase() };
  let rows = memorialsQuery();
  if (f.event === 'none') rows = rows.filter(m => !m.event_id);
  else if (toInt(f.event)) rows = rows.filter(m => m.event_id === toInt(f.event));
  if (f.q) rows = rows.filter(m => [m.name, m.community, m.submitter_name].some(x => (x || '').toLowerCase().includes(f.q)));
  const counts = db.prepare('SELECT COUNT(*) AS total, SUM(event_id IS NULL) AS unassigned FROM memorials').get();
  res.render('admin/memorials', { title: 'In memoriam', rows, filters: f, events: q.events.all(), counts });
});

// Photos are only shown to coordinators.
admin.get('/memorials/photos/:id', (req, res) => {
  const p = db.prepare('SELECT p.*, m.name FROM memorial_photos p JOIN memorials m ON m.id = p.memorial_id WHERE p.id = ?').get(toInt(req.params.id));
  if (!p) return res.status(404).send('Not found');
  res.set({ 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  if (req.query.download) res.attachment(`${p.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim() || 'photo'}-${p.id}.${p.filename.split('.').pop()}`);
  res.sendFile(path.join(PHOTO_DIR, p.filename), err => { if (err && !res.headersSent) res.status(404).send('Not found'); });
});
admin.post('/memorials/photos/:id/delete', requireAdmin, (req, res) => {
  const p = db.prepare('SELECT * FROM memorial_photos WHERE id = ?').get(toInt(req.params.id));
  if (p) { fs.rmSync(path.join(PHOTO_DIR, p.filename), { force: true }); db.prepare('DELETE FROM memorial_photos WHERE id = ?').run(p.id); flash(req, 'success', 'Photo removed.'); }
  res.redirect('/admin/memorials' + (p ? '#m-' + p.memorial_id : ''));
});
admin.post('/memorials/:id/assign', (req, res) => {
  const m = db.prepare('SELECT id, name FROM memorials WHERE id = ?').get(toInt(req.params.id));
  if (m) {
    const evId = toInt(req.body.event_id, 0);
    const ev = evId ? q.eventById.get(evId) : null;
    db.prepare('UPDATE memorials SET event_id = ?, admin_note = ? WHERE id = ?').run(ev ? ev.id : null, clean(req.body.admin_note, 500) || null, m.id);
    flash(req, 'success', ev ? `${m.name} will be remembered at ${ev.title} (${fmtShort(ev.event_date)}).` : `${m.name} is no longer assigned to a Mass.`);
  }
  res.redirect(safeNext(req.body.back, '/admin/memorials'));
});

admin.post('/memorials/:id/delete', requireAdmin, (req, res) => {
  deleteMemorialPhotos(toInt(req.params.id));
  db.prepare('DELETE FROM memorials WHERE id = ?').run(toInt(req.params.id));
  flash(req, 'success', 'Name removed.');
  res.redirect('/admin/memorials');
});

// Printable list for the celebrant: one celebration, or all grouped by celebration.
admin.get('/memorials/print', (req, res) => {
  const evId = toInt(req.query.event, 0);
  const events = (evId ? [q.eventById.get(evId)].filter(Boolean) : q.events.all())
    .map(e => ({ ...e, names: memorialsQuery('WHERE m.event_id = @id', { id: e.id }) })).filter(e => evId || e.names.length);
  res.render('admin/memorials-print', { title: 'In memoriam · print', events, withBios: req.query.bios !== '0', printedAt: new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }) });
});

admin.get('/memorials.csv', (req, res) => {
  const head = ['Name', 'Date of death', 'Community', 'Involvement in Jesus Youth', 'Biography', 'Remembered at', 'Mass date', 'Submitted by', 'Submitter email', 'Submitter phone', 'Relationship', 'Coordinator note', 'Photos', 'Submitted (UTC)'];
  const lines = [head.join(',')].concat(memorialsQuery().map(m => [m.name, m.date_of_death, m.community, m.involvement, m.biography, m.event_title || 'Not yet assigned', m.event_date || '', m.submitter_name, m.submitter_email, m.submitter_phone, m.relationship, m.admin_note, m.photos.length, m.created_at].map(csvCell).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="upstream-in-memoriam.csv"');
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
  res.render('admin/users', { title: 'Coordinators', users: db.prepare('SELECT id,name,email,role,created_at FROM users ORDER BY role, name').all(),
    candidates: db.prepare(`SELECT id, name, email, community FROM volunteers WHERE password_hash IS NOT NULL
      AND lower(email) NOT IN (SELECT lower(email) FROM users) ORDER BY name COLLATE NOCASE`).all() });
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
// Make a volunteer who created an account a coordinator (or admin). They keep their email and password;
// logging in then opens the coordinator dashboard. Their volunteer sign-up stays in the pool.
function promoteVolunteer(req, res, back) {
  const v = db.prepare('SELECT id, name, email, password_hash FROM volunteers WHERE id = ?').get(toInt(req.body.volunteer_id || req.params.id));
  const role = req.body.role === 'admin' ? 'admin' : 'coordinator';
  if (!v) flash(req, 'danger', 'Choose a volunteer.');
  else if (!v.password_hash) flash(req, 'danger', `${v.name} hasn't created an account (they signed up without a password). Add them below with a temporary password instead.`);
  else if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(v.email)) flash(req, 'danger', `${v.name} is already a coordinator.`);
  else {
    db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)').run(v.name, v.email.toLowerCase(), v.password_hash, role);
    flash(req, 'success', `${v.name} is now ${role === 'admin' ? 'an admin' : 'a coordinator'}. They log in with the same email and password and will land on the Dashboard.`);
  }
  res.redirect(back);
}
admin.post('/users/promote', requireAdmin, (req, res) => promoteVolunteer(req, res, '/admin/users'));
admin.post('/volunteers/:id/promote', requireAdmin, (req, res) => promoteVolunteer(req, res, clean(req.body.back, 300).startsWith('/admin/volunteers') ? clean(req.body.back, 300) : '/admin/volunteers'));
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
