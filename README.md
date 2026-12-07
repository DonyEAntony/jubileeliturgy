# jubileeliturgy.org — UPSTREAM Liturgy

Liturgy hub, volunteer sign-up and coordinator dashboard for the Jesus Youth USA 25th Jubilee Conference (UPSTREAM), December 29, 2026 – January 2, 2027, Ridgecrest Conference Center, NC.

Stack: Node.js 22.13+ (uses the built-in `node:sqlite`, so there are no native add-ons to compile), Express, EJS, Passport (local), Bootstrap 5 (bundled in `public/vendor`).

## What it does

**Public (no login)**
- `/`: all celebrations with celebrant, homilist and how many places are still to fill
- `/events/<slug>`: details for one celebration (time, room, readings, Adoration) and its ministries with fill bars. Names are never shown publicly.
- `/resources`: an editable "what to expect" page

**Volunteers (account required; anyone can register at `/register`)**
- `/signup`: **common sign-up**, grouped as Roman Rite, Holy Qurbana and all celebrations. One **"Altar server"** option per rite covers that rite's altar server, thurifer, mitre and crosier bearer roles. **Master of Ceremonies** is offered per rite. Ushers (General volunteers pool) and choir (Music ministry) are handled by other teams, so they aren't offered here.
- `/lectors`: **lector sign-up**: **Lector – Roman Rite** and/or **Lector – Holy Qurbana**
- `/remember`, **In memoriam**: submit a departed Jesus Youth member to be remembered at Mass (name, date of death, community, involvement in Jesus Youth, short biography, with family permission). Coordinators choose the Mass.
- `/me`, **My assignments**: the assignments coordinators made, with **I'll be there** and **Can't make it** buttons, sign-up summary, names submitted for remembrance (and the Mass each was assigned to), leave a pool, change password
- The site sends no email, so if a volunteer forgets their password an admin sets a temporary one under **Volunteers → Reset password**

**How roles map to sign-ups:** each role at a celebration is filled from a **sign-up option**, for example the Thurifer role from "Altar server – Roman Rite". Roles that share an option share the same pool of volunteers. A role can instead be marked **handled by another team** (e.g. "Music ministry"): it then shows publicly as such, doesn't count toward places to fill, and isn't assigned here. Change any of this under **Edit role**.

**Coordinators (same `/login` page; coordinator accounts are added by an admin)**
- Dashboard: totals, a roster for each celebration, the **volunteer pool** (lectors, common, unassigned) and interest per ministry against places needed
- Manage a celebration: edit details, add or edit roles (each role is filled from the **lector** or the **common** pool), and **Assign** people. The assign list ranks volunteers as "available and asked for this ministry", then "available, other ministries", then everyone else, and flags anyone already serving at that Mass.
- Statuses: **Assigned** (awaiting the volunteer's reply), **Confirmed**, **Declined**
- Run sheet: a printable roster of everyone assigned, with phone numbers and a "present" column
- Volunteer pool: filter by pool, ministry, availability or "not yet assigned"; download the **Pool CSV** or the **Assignments CSV**
- **Clergy**: a list of bishops, priests and deacons (title, rite, diocese or eparchy, contact details, travel dates, languages, and whether the letter of suitability or celebret has arrived). On each celebration's page, **Clergy** lets you assign Principal celebrant, Homilist, Concelebrant, Deacon, Confessor, Exposition / Benediction or Adoration lead, each marked Invited, Confirmed or Declined. It checks order (only bishops and priests celebrate, concelebrate or hear confessions; the Deacon role is for deacons) and warns about two principal celebrants, a rite mismatch (bi-ritual faculties) or a missing suitability letter. Assigned celebrants and homilists replace the plan text on the public pages, and there's a printable clergy schedule and a CSV. Clergy contact details are never public.
- **In memoriam**: every submitted name, with search and "not yet assigned" filters. Assign each to a Mass, print the list per Mass (with or without biographies) for the celebrant, or download a CSV. Assigned names also appear on that Mass's run sheet.
- Drafts: a new celebration starts hidden until you tick "Published"

**Admins only**
- Add or remove coordinators (each person has their own login)
- Edit the site text (title, tagline, welcome, resources)
- Delete celebrations or volunteers
- Download a full database backup (`/admin/backup`)

**Eucharistic Adoration & Benediction** is its own celebration (rite "Adoration") on Dec 30, Dec 31 and Jan 1, separate from the Masses. Its clergy roles are Exposition / Benediction, Adoration lead, Deacon and Confessor. Its volunteer roles are Adoration prayer team, Adoration music, servers for Benediction and a sacristan.

The celebrations (five Masses and three Adoration services), their roles and starting counts come from `seed.js` (taken from the Master Liturgical Coordination Plan) and load on the first run only. After that, change everything in the dashboard.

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

## Mass formulary (Masses for Various Needs and Occasions)

Each Roman Rite Mass has a **Mass formulary** setting on its admin page: *Proper of the day*, a Mass for Various Needs and Occasions or Votive Mass from the Roman Missal (with its Lectionary Vol. IV numbers), or *Other*. Each choice also gets an approval status (Proposed, Needs bishop's permission, Approved, Not permitted) and an optional public note. The admin page gives guidance for the liturgical day (GIRM 374–376): solemnities are not permitted, the Christmas Octave needs the diocesan bishop's permission, and Christmas weekdays and obligatory memorials are at the celebrant's judgment. The chosen Mass shows on the celebration page, the lector and sign-up forms, the dashboard and the run sheet. Update *Readings* once the readings are chosen.

## Sign-up without accounts, and assignment lookup

The lector and servers forms, and the In memoriam form, are open to everyone; an account is optional. Without an account, people give their email; a second sign-up with the same email adds to the first (it never removes choices). `/assignments` finds assignments by last name (exact last word of the name, ignoring case and accents) and shows names, roles and celebrations only, never contact details. Accepting or declining needs the email used to sign up. Creating an account later with the same email attaches to the earlier sign-up.

## Memorial photos

The In memoriam form takes up to 3 photos (JPEG, PNG or WebP, 8 MB each; the browser shrinks large photos first). They are stored in `memorial-photos/` next to the database (outside the app folder, so deploys keep them) and are visible only to coordinators, on the In memoriam page and the print view. **The Backup button saves the database only**: copy the `memorial-photos` folder separately (Hostinger File Manager) to keep the photos.
