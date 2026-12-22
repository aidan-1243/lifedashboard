# Life Dashboard: setup guide

The app is a Cloudflare Worker (free plan). It has a small database, runs a check every
15 minutes, and sends its own notifications to your iPhone (Web Push from the Home Screen app).

Node.js is installed at `~/.local/node`. In Terminal, run this once per window before
the commands below:

```bash
export PATH=$HOME/.local/node/bin:$PATH && cd ~/Documents/Claude/life-dashboard
```

---

## 1. Try it locally (already set up)

```bash
npx wrangler dev --test-scheduled
```

Open http://localhost:8787. The local password is the `APP_TOKEN` line in `.dev.vars`.
The local database holds test data only.

## 2. Get notifications on your iPhone

1. Open Life from its **Home Screen icon** (iPhone only allows notifications there, not in Safari).
2. Go to **Settings › Notifications › Turn on notifications** and allow them when iOS asks.
3. Do this on each phone. Tapping a notification opens Life.

## 3. Getting changes online

The app is already online. **Pushing to GitHub is all it takes**: Cloudflare picks up the push and
puts it live within a few minutes. Before pushing, run the check (about 15 seconds):

```bash
npm run check
```

- Don't run `wrangler deploy` by hand: it puts whatever is on this Mac online, finished or not.
- Changes to the database (files in `migrations/`) don't ship with a push. Each is run once, by hand,
  before the push that needs it.
- Signing in uses an email code from Cloudflare, not a password. (`APP_TOKEN` is only for the copy on this Mac.)
- On a new phone: open the app's address in Safari, sign in with the email code, then
  **Share › Add to Home Screen**.

Starting again from nothing (new Cloudflare account, new database) is described under "Database" in `CLAUDE.md`.

## 4. Load your contacts (one time)

1. On your Mac, open **Contacts**, choose **All Contacts**, and press ⌘A.
2. Choose **File › Export › Export vCard…** and save the file.
3. In the app, go to **Settings › Import contacts** and choose that file.

Running it again later updates existing people; it doesn't create duplicates. Then open
anyone you want to keep in touch with and set **Check in** (every 2 weeks, monthly, and so on).

## 5. Calendar sync (Apple Shortcut, private)

Your calendar stays private: no public link. A Shortcut on your iPhone sends the next 14
days of events to the app.

In the **Shortcuts** app, create a new shortcut named "Sync Life Calendar":

1. **Find Calendar Events** where *Start Date* is in the next *14 days*. Sort by Start Date, limit off.
2. **Repeat with Each** item in Calendar Events:
   - **Text**: `[Start Date]|[End Date]|[Is All Day]|[Title]`
     - Tap each date variable and set its format to **ISO 8601**.
3. After the loop: **Combine Text** using *Repeat Results*, separated by **New Lines**.
4. **Get Contents of URL**:
   - URL: `https://<your-url>/api/events/sync`
   - Method: **POST**
   - Headers: `CF-Access-Client-Id` and `CF-Access-Client-Secret` (the same key as in section 7), and `Content-Type` = `text/plain`
   - Request Body: **File**, set to *Combined Text*

Then go to **Automation › New › Time of Day**, pick 6:30 AM daily, set it to
**Run Immediately**, and choose this shortcut. Run it once by hand to check: the
Today screen should show your events.

Each line looks like `2026-11-24T14:00:00-06:00|2026-11-24T15:00:00-06:00|No|HOA board call`.

**Shared calendar.** End each line with `|cal:` and the event's *Calendar* name, like
`...|No|Dinner with the Smiths|Their place|cal:Aidan & Logan`. Events on the calendar named in
Settings › Calendar › Shared calendar (default "Aidan & Logan") show up for both people; every
other calendar stays private to whoever synced it. Lines without `cal:` still work (private).

## 6. Wayfare booking reminders

Ask Claude to "sync Wayfare to my Life Dashboard". It reads your Wayfare trips and sends
anything still unbooked to:

```
POST /api/sync/items
{"source": "wayfare", "items": [{"external_id": "...", "title": "Book Costa Rica hotel", "due_at": "2026-12-01T15:00:00Z"}]}
```

Synced items nag hourly once they're past due. Running the sync again only changes what changed in
Wayfare; anything you edited, checked off or deleted in Life stays that way. Send `"done": true` to close one.

---

## How reminders behave

| Setting | What happens once it's due |
|---|---|
| Nag until done: off | One notification |
| Hourly | A notification every hour until you tap **Done** (dismissing doesn't stop it) |
| Daily | One a day, at the time you pick |
| Weekly | One a week, on the day and time you pick |

- **Quiet hours** (default 10pm to 7am) pause all nags, except the first alert for a dose or routine you set at that time. Change them in Settings.
- The **morning briefing** (default 7am) lists today's events, birthdays within a week,
  who's overdue for a check-in, and anything still nagging.
- **Repeating tasks**: tapping Done finishes that time only; the next one shows up when it's due.

## Quick add

Tap **+** and type in the box at the top. It picks up:

- **Dates:** today, tomorrow, "fri", "in 3 days", "Dec 28", "12/28", "next month"
- **Times:** "at 3pm", "at 5" (1 to 7 means afternoon), "at noon", "in 2 hours"
- **Repeats:** "every friday", "every mon and wed", "every other week", "every 3 months", "daily"
- **Nagging:** "keep bugging me", "nag me", "hourly", "remind me daily"
- **Areas:** HOA words (board, pool, dues…), travel (flight, hotel, book…), work (client, office…)
- **People:** any name from your contacts
- **Notes:** start with `note:` or `idea:`

What it understood shows under the box before you add it, and you can change anything afterward by tapping the item.

---

## 7. "Hey Siri, add to Life" (and Apple Watch)

Uses the same Cloudflare key as the calendar Shortcut. That key can only send
calendar events and add captures; it can't read anything.

New shortcut, named **Add to Life**:
1. **Dictate Text** (Stop Listening: After Pause)
2. **Get Contents of URL**
   - URL: `https://life-dashboard.lifedash-dxuk.workers.dev/api/capture`
   - Method: POST
   - Headers: `CF-Access-Client-Id`, `CF-Access-Client-Secret`, `Content-Type` = `text/plain`
   - Request Body: File → *Dictated Text*
3. **Speak Text** → *Contents of URL* (Siri reads back what was added)

In the shortcut's details (ⓘ), turn on **Show on Apple Watch**. Say
"Hey Siri, Add to Life", then speak naturally: "call mom tomorrow at 6pm, keep bugging me".

## 8. Event locations

In **Sync Life Calendar**, change the Text line inside the repeat to:
`[Start Date]|[End Date]|[Is All Day]|[Title]|[Location]`
The location then shows on the event.
