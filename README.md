# jubileeliturgy.org — UPSTREAM Liturgy

Liturgy hub, volunteer sign-up and coordinator dashboard for the Jesus Youth USA 25th Jubilee Conference (UPSTREAM), December 29, 2026 – January 2, 2027, Ridgecrest Conference Center, NC.

Stack: Node.js 22.13+ (uses the built-in `node:sqlite`, so there are no native add-ons to compile), Express, EJS, Passport (local), Bootstrap 5 (bundled in `public/vendor`).

## What it does

**Public (no login)**
- `/`: all celebrations with celebrant, homilist and how many places are still open
- `/events/<slug>`: details for one celebration (time, room, readings, Adoration) and its roles with fill bars
- `/signup`: volunteers pick roles across any celebrations and fill in the recruitment fields from the master plan. Full roles are disabled, and capacity is re-checked when the form is submitted.
- `/my/<private-link>`: each volunteer gets a private link to check their status ("Awaiting confirmation", "Confirmed") or cancel a role
- `/resources`: editable "what to expect" page

**Coordinators (`/login`)**
- Dashboard: totals, a roster table for each celebration, and the latest sign-ups
- Manage a celebration: edit every detail, add, edit or remove roles and counts, confirm or decline each volunteer, remove a sign-up
- Run sheet: a printable roster of confirmed ministers, with phone numbers and a "present" column
- Volunteers: search everyone and see their roles; Export CSV of all sign-ups
- Drafts: a new celebration starts hidden until you tick "Published"

**Admins only**
- Add or remove coordinators (each person has their own login)
- Edit the site text (title, tagline, welcome, resources)
- Delete celebrations or volunteers
- Download a full database backup (`/admin/backup`)

The five celebrations, their roles and starting counts come from `seed.js` (taken from the Master Liturgical Coordination Plan) and load on the first run only. After that, change everything in the dashboard.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | yes, on the server | Set to `production` (secure cookies) |
| `SESSION_SECRET` | yes, in production | A long random string, e.g. the output of `openssl rand -hex 32` |
| `ADMIN_EMAIL` | first run | Creates the first admin if there are no users yet |
| `ADMIN_PASSWORD` | first run | That admin's password (10+ characters). Change it under "My account" afterwards. |
| `ADMIN_NAME` | optional | Display name for the first admin |
| `DB_PATH` | strongly recommended | Absolute path to the SQLite file **outside** the deployed app folder, so redeploys never overwrite it |
| `PORT` | set by host | Port to listen on (default 3000) |

## Run locally

```bash
npm install
ADMIN_EMAIL=you@example.org ADMIN_PASSWORD=choose-a-long-one npm start
# open http://localhost:3000, coordinators log in at /login
```

## Deploy on Hostinger (Business plan, Web App)

1. Push this folder to a new **private** GitHub repo (for example `jubileeliturgy`). `node_modules` and `data` are already excluded by `.gitignore`. Alternatively, upload the zip.
2. In hPanel go to **Websites → Create site → Web App**, choose **jubileeliturgy.org**, then import the GitHub repo or upload the zip.
3. Build settings: **Node 22.x or newer** (the built-in SQLite needs Node 22.13+), install `npm install`, start `npm start`, entry `server.js`. Leave the build command empty.
4. Add the environment variables above. Set `DB_PATH` to a folder outside the app, for example `/home/<your-user>/jubileeliturgy-data/liturgy.db`. Use the same approach as your CCD app if you already keep its database outside the deploy folder.
5. Deploy, open https://jubileeliturgy.org, and log in at `/login` with `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
6. Change your password under **My account**, add coordinators under **Coordinators**, and update times and rooms as they're confirmed.
7. Use **Backup** regularly, especially before redeploying.

## Notes
- Sign-ups never show volunteers' names publicly; the public pages show counts only.
- The site sends no email. Coordinators contact volunteers from the dashboard (email links) or the CSV export.
- Security: Helmet with a CSP, CSRF tokens on every form, bcrypt-hashed passwords, rate-limited login and sign-up, a honeypot field against spam bots, escaped output, and CSV export guarded against spreadsheet formula injection.
