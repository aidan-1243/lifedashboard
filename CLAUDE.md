# Life: read this first

A personal life organizer used every day by two people on their phones (Home Screen web app) and on a kitchen
display. Cloudflare Worker + D1 (SQLite) + plain JavaScript. No framework, no build step, no TypeScript: keep it so.
The owner is not a programmer. Explain in plain words, and ask before choosing between visual designs.

## Shipping
- **Pushing `main` to GitHub puts it live** (Cloudflare builds and deploys it). The owner does the push.
  Never run `wrangler deploy`. Never run anything `--remote` without the owner's OK.
- Database changes don't ship with a push. They are run by hand, **before** pushing code that needs them, and must
  not break the code that is live now (add columns; drop later).
- Before every push: `npm run check`. Then try the thing you changed, by hand, in a running copy.
- Commit messages say what changed for the person using it ("Dinners: Open recipe link in the dinner sheet").

## Run and check
```bash
export PATH=$HOME/.local/node/bin:$PATH     # Node 22
npm test                                    # real server code on an in-memory database; under a second
npm run check                               # syntax + tests + opens every screen and pop-up in headless Chrome; ~15 s
npx wrangler dev --test-scheduled           # http://localhost:8787, local test data only (.claude/launch.json)
```
- `npm test` alone never loads `public/app.js`: a typo there passes every test and shows a blank app. `npm run check` does.
- The check only opens things; it doesn't tap Done or Save. A new screen or pop-up needs a line in `scripts/check.mjs`.
- Fixing a bug: add a test that fails without the fix (`tests/server.test.mjs` can fake the clock, the phone and TVmaze).
- Act as person 2 locally: `localStorage.life_dev_user = '2'` (needs LOCAL_DEV=1 in `.dev.vars` and a users row).
- Secrets live in `.dev.vars` and Cloudflare. Don't print or commit them.

## Files
| File | What |
|---|---|
| `src/worker.js` | Server: `route` (sign-in) → `handleApi` (all routes, one if-chain) ; `runCron` every 15 min (all notifications) |
| `src/webpush.js` | Encrypts and sends one notification |
| `public/app.js` | Every screen, in one closure. `viewX()` returns a screen's HTML, `openX()` fills the pop-up `#sheet` and calls `showSheet()`, `render()` redraws, one click handler maps `data-act="..."` to actions |
| `public/tasks.js` | Schedules: which occurrences are due, streaks, `todoOcc`. **Shared by app and server** |
| `public/meds.js` | The repeat engine under tasks.js. Shared |
| `public/home.js` | Home chores' own due rules (counted from when you last did it). Shared |
| `public/rewards.js`, `parse.js`, `vcard.js` | Card credits; quick-capture text; contacts import. Shared |
| `public/theme.js`, `sw.js` | Day/night colors (runs before the app); notifications only, **no offline cache** |
| `public/style.css` | The palettes at the top are generated: edit `scripts/palettes.py`, not the CSS |
| `scripts/check.mjs` | The check to run before a push |
| `docs/tasks-design.md` | Why everything is a task (some details are out of date) |
| `schema.sql`, `migrations/` | See Database |

## Data model
Almost everything is a row in **tasks**; each done/skip is a row in **task_log**.
- `kind`: task, habit ("Routine" on screen), med, home, birthday, pdate (important date), catchup, credit, meal, show.
- `details` is JSON whose fields depend on the kind. New per-kind fields go there: no migration needed.
- An everyday task can carry a checklist: `details.checklist = [{ id: 'c1', text, group?, done? }]` (`TK.parseChecklist`).
  A tick goes through `POST /api/tasks/:id/check` (changes that one item only); the words are edited as text and saved with Save.
- `task_log.occ` says *which* occurrence: `2026-12-22`, or `2026-12-22 08:00` if the task has times. Build it with
  `TK.occKey`. A timed task logged under the bare date counts as not done. Catch-up talks always include a time.
- Not tasks: people, person_dates, gifts, trips, documents, events (wiped and re-sent by each calendar sync),
  event_prefs, rw_* (cards, uses, points), push_subs, settings, users.
- birthday / pdate / catchup rows are rebuilt from People (`syncPeopleTasks`), credit rows from cards
  (`syncCreditTasks`). Change the source, not the task's title or date: the next sync overwrites those.
- `legacy_ref` is the unique outside id, still in use despite the name: `bday:<person>`, `pdate:<person_dates id>`,
  `catchup:<person>`, `credit:<card>:<benefit>`, `meal:<date>`, `x:<source>:<id>` (person 2: `x:u2:<source>:<id>`),
  `x:doc:` `x:gift:` `x:backup:` `x:rwfee:` `x:rwcert:`. Older rows: `habit:` `med:` `home:` `item:`.
- Four kinds are reshaped to older layouts for the screens: task → `data.items` (`itemsFromTasks`), med → `data.meds`
  / `data.med_logs` (`medsFromTasks`), home and meal on the server (`loadHome`/`saveHomeTask`, `loadMeals`).
- Deleting a task = `archived = 1`. Deleting a person, trip, document, gift or card is permanent.

## Rules and traps
1. **9:00 am means "no time"** in the item shape (`due_at`): `todoFields`/`moveTodo` on the server, `hasTime` in the app.
   `/api/tasks` stores 09:00 as a real time, but Today still shows it as untimed.
2. **Unknown fields are dropped without an error.** Allow-lists: `homeFields`, `taskFields`, `ITEM_FIELDS`,
   `PERSON_FIELDS`, the settings list in `handleApi`. An unknown `kind` is saved as `task`.
3. PATCH `/api/tasks/:id` **replaces all of `details`**: send `{ ...t.details, yours }`. Home chores go through
   `/api/home/tasks` (which merges), never `/api/tasks`.
4. For a repeating task `date` is where the schedule starts, not the next due day. "Move to tomorrow" is
   `details.moved = { occ, date, time }` for one occurrence. Done and Undo send the `occ` they are for, so a double tap
   or an old Undo can't touch another day.
5. **D1 allows 100 bound values per query.** For lists use `IN (SELECT value FROM json_each(?))`. The tests enforce this.
6. Settings are strings. Person 1 has plain keys, others `u2:wrap_hour`; the `HOUSEHOLD_SETTINGS` are shared. Person 2
   never inherits person 1's value, so defaults go in `DEFAULT_SETTINGS`. event_prefs uses `u2|<key>`.
7. Who sees and who is reminded are different: `user_id`/`shared` = sees; `remind_to` null = owner, 0 = both, n = that person.
   Setting `remind_to` always turns `shared` on. A new route must check `owns(...)`.
8. The server works in `env.TZ` (America/Chicago); the app uses the phone's time zone. Keep dates as `YYYY-MM-DD` text
   and use `TK.addDays` (`plusDays` for Date objects), never + 24 hours: two days a year are 23 or 25 hours long. `ymd()` in home.js is UTC; in app.js and rewards.js it is local.
9. Birthdays may have no year: `--MM-DD` in people, stored as year 2000 on the task. Work out ages from the person, not the task.
10. Every change returns fresh data (`x-want-state` → `_state`), which `refresh()` uses. After any `api()` change call `refresh()`.
11. The app reloads itself when a new release is online: `/api/state` carries the release id, `refreshOrReload()` compares it. Nothing to list.
12. Escape anything typed by a person with `esc()` before putting it in HTML. No inline scripts or outside files (CSP).
13. A reminder is recorded (`task_nags` / `home_nags`) only after `push()` succeeds, so failures retry. Keep that order.
    A push `tag` makes a new notification replace the old one: don't change it when rewording.
14. Undo entries are saved on phones for 3 days (`life_history2`): keep accepting their old shapes in the API.
15. Wayfare syncs: `details.synced` is what the last sync sent. Only differences from it are applied, so edits, check-offs
    and deletes made here stay.
16. Rewards tasks (`x:rwfee:`, `x:rwcert:`) are put away by the server when their reason ends (`details.gone`).
17. One list in Lists has its own address (`#all/meds`, read by `openList()`), so the phone's back gesture works. Don't keep the open list in `ui`.
18. A pop-up that can change while open sets `sheet.redraw` after `showSheet()`, so Undo in a message refreshes it too.
19. Lateness is worded by `lateText`/`daysLate` in the app and `whenText` on the server: keep them the same ("3 days late", never "overdue").
20. `/api/state` reads through `oneTrip(env)`: every read started at the same moment goes to the database as one request. An `await`
    between two reads there costs another trip (a test counts them). `theme.js` asks for the first state before app.js has loaded.
21. Cloudflare Access is the only sign-in. Without it only the test copy opens (`isTestCopy`: LOCAL_DEV=1 at localhost).
22. Still in the live database but not used: `contact_log` (backup), `auth_failures`, `events.travel_min`, `event_prefs.leave`/`travel_min`.

## Look and wording (the owner's choices)
- Text buttons are small pills (`class="link"`), never underlined. Each kind of icon has its own soft color (`.k-<kind>`).
- In a pop-up: "Cancel" beside Save, "Close" when there is nothing to save, "Done" only for finishing something.
  Delete is bottom left, Edit top right. Removing something small offers Undo; bigger deletes ask first.

## Database
- `schema.sql` is the database exactly as it is online (compared 2026-12-22). A new copy is that one file, and the tests use it.
- To change it: add `migrations/YYYY-MM-DD-what.sql` **and** make the same change in `schema.sql`. Run `npm test`, then ask
  the owner before running the migration on the live database.
- `migrations/archive/` is history: already run, never run again.

## Where to change common things
| Change | Places |
|---|---|
| Wording of a notification | worker.js only: everyday task `runCronFor`; routine, med, people `sendTaskReminders`; Home `sendHomeReminders`; credits `sendRewardsReminders`; shows `sendShowReminders`/`refreshShows`; `sendBriefing`; `sendWrapUp` |
| A field on Home chores | worker.js `homeFields`, `loadHome`, `saveHomeTask`; app.js `openHomeTask` (the form **and** the `body` it sends) |
| A field on a task, routine or med | app.js `openTask` (form and `body.details`); the server keeps any `details` |
| A setting | worker.js settings list + `DEFAULT_SETTINGS`; app.js `viewSettings`, and the auto-save form ids in the `change` handler |
| A new kind | worker.js `taskFields`, `sendTaskReminders`; app.js `TASK_MAIN/ICON/NOUN`, `KIND_ORDER`, `entriesFor` + late block + `doneRows` (Today), `openDay`, `ALL_TYPES`, `allSections`, `listCount`, `viewSearch`, `ADD_KINDS`, `addKind`; a `.k-<kind>` color. Miss the Today part and it nags but can't be found |
| Birthdays | app.js `birthdayIn`, `entriesFor`, week-strip dot, `viewRadar`, `openDay`, `taskOcc`; worker.js `daysUntilBirthday`, `yearlyDate`, `syncPeopleTasks`, `sendBriefing` |
