# WhatsApp Birthday Bot

Birthday flyer scheduling for University of Colombo, Faculty of Technology, 22/23 batch.

## Workflow

1. Upload a completed birthday flyer to the Rep Group.
2. Baileys saves the image in `downloads/`. Groq Vision extracts its name and date. Images classified as raw photographs are ignored.
3. SQLite stores the pending post. The bot replies with its date and ID; the same person on the same date is accepted once, whatever the capitals or spacing. A date that does not exist, has passed, or is over a year away is refused. If a flyer shows no year, the closest occurrence is used.
4. At 9 PM, the Rep Group receives tomorrow's preview and a warning for unfinished form designs.
5. At midnight, the bot sends that date's pending posts to the Main Group, marks successful posts completed and deletes their images.

Schedules use `TIMEZONE`, defaulting to `Asia/Colombo`. One scheduler manager uses the currently connected socket. A 30-second check sends an evening preview that was held up, until midnight. See [production repair and deployment guide](PRODUCTION_FIX.md).

### Missed birthday posts

Birthday posts go out by themselves only at 12:00 AM. A connection that returns while the clock still shows 12:00 AM is in time; from 12:01 AM the post is missed. **A missed post is never sent later**, because the reps post it by hand and a late automatic post would be a second one.

Each missed post is taken off the queue, stored in `missed_posts`, and reported to the Rep Group once, as soon as WhatsApp is connected, with the reason: WhatsApp was disconnected, the bot was not running, the bot was paused, or the picture is gone. If the connection broke while a post was being sent, the bot cannot know whether it arrived, so the warning asks the reps to look in the Main Group first. If a warning itself breaks off that way, it is not repeated either; the post is still in `/list` and in Telegram.

When this version starts for the first time, posts from earlier days are recorded without a warning.

For a flyer dated today, react to the bot's prompt with 👍 to send immediately or ❌ to cancel. Any skin tone works, and the prompt still works after a restart.

## Setup

Install Node.js compatible with the dependencies in `package-lock.json`, then run `npm ci`. The current Baileys bot does not require Chrome or Puppeteer.

Create `.env` in the project root:

```env
GROQ_API_KEY=your-groq-api-key
REP_GROUP_ID=your-rep-group-id@g.us
MAIN_GROUP_ID=your-main-group-id@g.us
TIMEZONE=Asia/Colombo
PORT=3000
# Shared password for the form address. Without it, new forms are refused.
FORM_SECRET=a-long-random-text
# Alerts when WhatsApp disconnects or a post is missed. Without them, nobody is told.
TELEGRAM_BOT_TOKEN=token-from-BotFather
TELEGRAM_CHAT_ID=your-chat-id
# Optional: override the default in src/vision.js with a vision-capable model.
# GROQ_VISION_MODEL=your-vision-model
# BIRTHDAY_CAPTION="Happy Birthday, {name}!"
```

`{name}` in the caption uses the first suitable name component; `{date}` uses the scheduled date.

Run `npm start` and scan the terminal QR code using the bot's WhatsApp account. Credentials persist in `.baileys_auth/`.

To discover group IDs, initially configure nonempty placeholder group IDs and start the bot. From another WhatsApp account, send `/id` in each target group. Copy the returned IDs into `.env` and restart. The legacy `tools/list-groups.js` still uses WhatsApp Web.js, which is no longer a dependency; use `/id` instead.

## Commands

Rep Group messages use bold uppercase headings, short separators, grouped
birthday details and clear next steps. Monthly reports put dates before names.
A short English footer marked 💬 uses “Yo”, “bro”, “my guy” and “boss”. Footers rotate at midnight in
`Asia/Colombo`, repeat after seven days, and use no AI calls. Errors and recovery
instructions stay plain. Main Group birthday messages are unchanged. Edit the
footer collections in `src/rep-messages.js` to adjust the jokes. Shared layout
helpers are in `src/message-layout.js`.

Commands are restricted to the Rep Group, except `/id`. Any member can use them, except `/clear-form`, which needs a group admin. Capital letters do not matter.

| Command | Action |
|---|---|
| `/help`, `/menu` | Show command guide |
| `/add Name \| YYYY-MM-DD` | Supply details manually in an uploaded flyer's caption |
| `/list`, `/pending` | List pending posts, then the missed posts of the last 30 days |
| `/today`, `/tonight` | Show tomorrow's posts for the upcoming midnight |
| `/dispatch` | Send those same tomorrow-dated posts immediately; respects pause state |
| `/cancel ID`, `/delete ID` | Remove a pending post and its local image. That birthday needs a flyer again |
| `/status`, `/designs` | This month's form/design report |
| `/status next`, `/status 10` | Report for next month, or the next time that month comes round |
| `/pause`, `/resume` | Pause/resume flyer intake and scheduler dispatch |
| `/clear-form` | Group admins only: back up the database, then delete all form submissions |
| `/id` | Reply with the current chat ID, including outside the Rep Group |

If AI extraction fails, re-upload the flyer with a caption such as `/add Kasun Perera | 2026-10-18`. An attached image is required.

## Form API and monitoring

Express listens on `PORT` (default `3000`):

- `GET /ping` returns `pong`. This checks HTTP liveness, not WhatsApp connectivity.
- `POST /api/submit-form` accepts JSON with `name`, `birthday`, and `photoUrl`. It stores a submission awaiting a flyer and alerts the Rep Group for submissions in the current month. The request must carry `FORM_SECRET` in the `x-form-secret` header.

Google Forms/Sheets forwarding must be configured separately; no forwarding script or form frontend is included. In Google Apps Script, add the header to the existing request:

```js
UrlFetchApp.fetch(url, {
  method: 'post',
  contentType: 'application/json',
  headers: { 'x-form-secret': 'the same text as FORM_SECRET' },
  payload: JSON.stringify({ name, birthday, photoUrl }),
});
```

A form stands for a birthday every year, but a flyer is for one date. `/status` and the nightly reminder look for a flyer for the exact date, so last year's flyer or a cancelled post does not count. Names match despite capitals, spacing, initials or a missing surname.

## Telegram alerts

WhatsApp cannot report its own outage, so alerts go to Telegram:

- WhatsApp disconnected for 5 minutes, or logged out (at once). Repeated every 6 hours until it is back, then closed with one message.
- A birthday post that was missed, may not have been delivered, or has no picture.
- The nightly preview and missing flyers, when the Rep Group could not be told.
- A failed backup, or a crash.

To set it up: create a bot with [@BotFather](https://t.me/BotFather), send it any message, open `https://api.telegram.org/bot<TOKEN>/getUpdates` to find the chat `id`, put both values in `.env`, and run `npm run test-telegram`. If the whole server is down, nothing is sent; only an outside monitor watching `/ping` can notice that.

## Project files

| File | Purpose |
|---|---|
| `index.js` | Baileys connection, messages/reactions and Express API |
| `src/vision.js` | Groq image analysis |
| `src/database.js` | SQLite schema, post/form operations, pause state and backups |
| `src/scheduler.js` | Birthday post and 9 PM preview messages |
| `src/reliability.js` | When things are sent, missed posts and backups |
| `src/missed-posts.js` | Wording of missed-post warnings |
| `src/alerts.js`, `src/telegram.js` | Telegram alerts |
| `src/form-api.js` | Checks and stores forms from the Google Sheet |
| `src/dates.js`, `src/names.js`, `src/incoming.js` | Date rules, name matching, reading WhatsApp messages |
| `src/commands.js` | Commands and design reports |
| `ecosystem.config.js` | PM2 configuration |
| `src/downloader.js` | Legacy WhatsApp Web.js helper, unused by the current entry point |

SQLite data lives in `data/birthdays.db`, with tables `birthday_posts` (pending/completed/failed/missed), `form_submissions` (pending_design/designed), and `config`. The daily backup job copies the database into `data/backups/` and removes backups older than seven days.

Keep `.env` and `.baileys_auth/` private. Preserve `data/`, pending images in `downloads/`, and the session directory across deployments.

## Production

With PM2 installed:

```sh
pm2 start ecosystem.config.js
pm2 save
pm2 logs birthday-bot
```

Configure startup using your host's supported mechanism. PM2 runs one instance with automatic restarts and a 512 MB memory restart threshold. Restart the process after code or environment changes.

## Tests

Run `npm test`. Tests use simulated WhatsApp, Telegram and AI clients and an in-memory database, without accessing WhatsApp, Groq or production data.
